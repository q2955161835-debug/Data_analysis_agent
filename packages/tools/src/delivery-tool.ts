import { createHash, randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import {
  assertRelativeArtifactPath,
  type ArtifactRecord,
  type ArtifactRef,
  type WorkflowEvent,
} from '@data-analysis-agent/contracts'
import type { ProjectToolDefinition } from '@data-analysis-agent/harness-adapter'
import {
  affectedPaths,
  authorizeTool,
  classifyToolRisk,
  createApprovalRequest,
  type ApprovalRequest,
} from '@data-analysis-agent/policies'
import type { WorkflowState } from '@data-analysis-agent/workflow-core'

import { DataAnalysisToolError } from './worker-tool.js'
import { DeliveryLifecycle } from './delivery-lifecycle.js'
import { acquireDeliveryPublication } from './delivery-storage.js'


const VALIDATION_MEDIA_TYPE = 'application/vnd.da.validation+json'
const MANIFEST_MEDIA_TYPE = 'application/vnd.da.candidate-manifest+json'
const VALIDATION_PATH = 'output/acceptance/validation.json'
const SHA256 = /^[a-f0-9]{64}$/u
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/u


export interface DeliveryPublishRequest {
  taskId: string
  taskRoot: string
  stageId: string
  runId: string
  artifacts: ArtifactRef[]
}


export interface DeliveryToolOptions {
  taskRootFor(taskId: string): string
  getState(taskId: string): Promise<WorkflowState>
  appendWorkflowEvents?(events: readonly WorkflowEvent[]): Promise<void>
  requestApproval?(request: { id: string; summary: string }): Promise<'approved' | 'denied' | 'cancelled'>
  now?(): string
}


interface CandidateFile {
  path: string
  sha256: string
  bytes: number
  mediaType: string
}


interface LegacyCandidateManifest {
  schemaVersion: '1.0'
  candidateVersion: string
  files: CandidateFile[]
}

interface M3CandidateManifest {
  schemaVersion: '1.0'
  runId: string
  artifacts: CandidateFile[]
}

type CandidateManifest = LegacyCandidateManifest | M3CandidateManifest


function fail(code: string, message: string): never {
  throw new DataAnalysisToolError(code, message)
}


function equivalentPath(left: string, right: string): boolean {
  return path.relative(path.resolve(left), path.resolve(right)) === ''
}


function pathIsContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}


function requestFrom(value: unknown): DeliveryPublishRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('DELIVERY_REQUEST_INVALID', 'Delivery request must be an object')
  }
  const source = value as Record<string, unknown>
  for (const field of ['taskId', 'taskRoot', 'stageId', 'runId'] as const) {
    if (typeof source[field] !== 'string' || source[field].length === 0) {
      fail('DELIVERY_REQUEST_INVALID', `${field} is required`)
    }
  }
  if (!Array.isArray(source.artifacts) || source.artifacts.length === 0) {
    fail('DELIVERY_REQUEST_INVALID', 'artifacts must not be empty')
  }
  const artifacts = source.artifacts.map((value): ArtifactRef => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return fail('DELIVERY_REQUEST_INVALID', 'Each artifact must be an object')
    }
    const artifact = value as Record<string, unknown>
    if (typeof artifact.path !== 'string' || typeof artifact.sha256 !== 'string' || !SHA256.test(artifact.sha256)) {
      return fail('DELIVERY_REQUEST_INVALID', 'Each artifact requires a relative path and sha256')
    }
    assertRelativeArtifactPath(artifact.path)
    return {
      path: artifact.path,
      sha256: artifact.sha256,
      ...(typeof artifact.mediaType === 'string' ? { mediaType: artifact.mediaType } : {}),
    }
  })
  const request = {
    taskId: source.taskId as string,
    taskRoot: source.taskRoot as string,
    stageId: source.stageId as string,
    runId: source.runId as string,
    artifacts,
  }
  if (!IDENTIFIER.test(request.taskId) || !IDENTIFIER.test(request.stageId) || !IDENTIFIER.test(request.runId)) {
    fail('DELIVERY_REQUEST_INVALID', 'Delivery execution identifiers are unsafe')
  }
  return request
}


function digest(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}


async function readVerifiedFile(
  taskRoot: string,
  artifact: ArtifactRef,
  mismatchCode: string,
): Promise<Buffer> {
  assertRelativeArtifactPath(artifact.path)
  const absolute = path.join(taskRoot, ...artifact.path.split('/'))
  const [realTaskRoot, realArtifact] = await Promise.all([
    realpath(taskRoot),
    realpath(absolute).catch(() => fail(mismatchCode, `Artifact is missing: ${artifact.path}`)),
  ])
  if (!pathIsContained(realTaskRoot, realArtifact)) {
    fail(mismatchCode, `Artifact resolves outside taskRoot: ${artifact.path}`)
  }
  const info = await lstat(realArtifact).catch(() => fail(mismatchCode, `Artifact is missing: ${artifact.path}`))
  if (!info.isFile() || info.isSymbolicLink()) fail(mismatchCode, `Artifact is not a regular file: ${artifact.path}`)
  const contents = await readFile(realArtifact)
  if (artifact.sha256 === undefined || digest(contents) !== artifact.sha256) {
    fail(mismatchCode, `Artifact digest changed: ${artifact.path}`)
  }
  return contents
}


function parseEntries(source: Record<string, unknown>, key: 'files' | 'artifacts'): CandidateFile[] {
  if (!Array.isArray(source[key])) return fail('DELIVERY_MANIFEST_INVALID', `Candidate manifest ${key} are required`)
  return source[key].map((value): CandidateFile => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest file record is invalid')
    }
    const file = value as Record<string, unknown>
    if (
      typeof file.path !== 'string'
      || typeof file.sha256 !== 'string'
      || !SHA256.test(file.sha256)
      || !Number.isSafeInteger(file.bytes)
      || (file.bytes as number) < 0
      || typeof file.mediaType !== 'string'
    ) fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest file metadata is invalid')
    assertRelativeArtifactPath(file.path)
    return { path: file.path, sha256: file.sha256, bytes: file.bytes as number, mediaType: file.mediaType }
  })
}

function parseManifest(value: Buffer): CandidateManifest {
  let parsed: unknown
  try { parsed = JSON.parse(value.toString('utf8')) }
  catch { return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest is not valid JSON') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest must be an object')
  }
  const source = parsed as Record<string, unknown>
  if (source.schemaVersion !== '1.0') return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest schema is invalid')
  if (typeof source.runId === 'string' && IDENTIFIER.test(source.runId)) {
    return { schemaVersion: '1.0', runId: source.runId, artifacts: parseEntries(source, 'artifacts') }
  }
  if (typeof source.candidateVersion === 'string' && IDENTIFIER.test(source.candidateVersion)) {
    return { schemaVersion: '1.0', candidateVersion: source.candidateVersion, files: parseEntries(source, 'files') }
  }
  return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest run or version is invalid')
}


function parseValidation(value: Buffer): { status: 'passed' | 'failed' | 'blocked'; candidateManifestSha256: string; planVersion?: number } {
  let parsed: unknown
  try { parsed = JSON.parse(value.toString('utf8')) }
  catch { return fail('DELIVERY_VALIDATION_INVALID', 'Validation artifact is not valid JSON') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('DELIVERY_VALIDATION_INVALID', 'Validation artifact must be an object')
  }
  const source = parsed as Record<string, unknown>
  if (
    source.schemaVersion !== '1.0'
    || !['pass', 'fail', 'passed', 'failed', 'blocked'].includes(String(source.status))
    || typeof source.candidateManifestSha256 !== 'string'
    || !SHA256.test(source.candidateManifestSha256)
    || !Array.isArray(source.checks)
    || (source.planVersion !== undefined && (!Number.isSafeInteger(source.planVersion) || (source.planVersion as number) < 1))
  ) {
    return fail('DELIVERY_VALIDATION_INVALID', 'Validation artifact schema is invalid')
  }
  return {
    status: source.status === 'pass' ? 'passed' : source.status === 'fail' ? 'failed' : source.status as 'passed' | 'failed' | 'blocked',
    candidateManifestSha256: source.candidateManifestSha256,
    ...(source.planVersion === undefined ? {} : { planVersion: source.planVersion as number }),
  }
}


function manifestFiles(manifest: CandidateManifest): CandidateFile[] {
  return 'runId' in manifest ? manifest.artifacts : manifest.files
}


function candidatePrefix(manifest: CandidateManifest): string {
  return `output/candidate/${'runId' in manifest ? manifest.runId : manifest.candidateVersion}/`
}


async function finalVersion(finalRoot: string, manifest: CandidateManifest): Promise<string> {
  if (!('runId' in manifest)) return manifest.candidateVersion
  let entries: Dirent<string>[] = []
  try { entries = await readdir(finalRoot, { withFileTypes: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const versions = entries
    .filter(entry => entry.isDirectory() && /^v\d{3,}$/u.test(entry.name))
    .map(entry => Number(entry.name.slice(1)))
    .filter(Number.isSafeInteger)
  return `v${String((versions.length === 0 ? 0 : Math.max(...versions)) + 1).padStart(3, '0')}`
}


export function createDeliveryApprovalRequest(request: DeliveryPublishRequest): ApprovalRequest {
  return createApprovalRequest({
    gate: 'delivery',
    taskId: request.taskId,
    stageId: request.stageId,
    runId: request.runId,
    toolName: 'delivery_publish',
    args: request,
    summary: `Publish validated candidate artifacts for ${request.taskId}`,
    risks: classifyToolRisk('delivery_publish', request),
    affectedPaths: affectedPaths(request),
  })
}


async function pathExists(candidate: string): Promise<boolean> {
  try { await stat(candidate); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}


function finalRecord(
  artifactPath: string,
  contents: Buffer,
  mediaType: string | undefined,
  createdAt: string,
): ArtifactRecord {
  return {
    path: artifactPath,
    sha256: digest(contents),
    bytes: contents.byteLength,
    createdAt,
    ...(mediaType === undefined ? {} : { mediaType }),
  }
}


export function createDeliveryTool(options: DeliveryToolOptions): ProjectToolDefinition {
  const appendWorkflowEvents = options.appendWorkflowEvents
  const requestApproval = options.requestApproval
  const now = options.now ?? (() => new Date().toISOString())
  if ((appendWorkflowEvents === undefined) !== (requestApproval === undefined)) {
    fail('DELIVERY_APPROVAL_CONFIGURATION_INVALID', 'Official approval requires atomic workflow event persistence')
  }
  return {
    name: 'delivery_publish',
    description: 'Atomically publish a validated and exactly approved candidate delivery version.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['taskId', 'taskRoot', 'stageId', 'runId', 'artifacts'],
      properties: {
        taskId: { type: 'string', minLength: 1 },
        taskRoot: { type: 'string', minLength: 1 },
        stageId: { type: 'string', minLength: 1 },
        runId: { type: 'string', minLength: 1 },
        artifacts: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['path', 'sha256'],
            properties: {
              path: { type: 'string', minLength: 1 },
              sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              mediaType: { type: 'string', minLength: 1 },
            },
          },
        },
      },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['published'],
      properties: {
        published: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['path', 'sha256', 'bytes', 'createdAt'],
            properties: {
              path: { type: 'string', minLength: 1 },
              sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              mediaType: { type: 'string', minLength: 1 },
              bytes: { type: 'integer', minimum: 0 },
              createdAt: { type: 'string', minLength: 1 },
            },
          },
        },
      },
    },
    async execute(args, signal) {
      const request = requestFrom(args)
      if (!equivalentPath(request.taskRoot, options.taskRootFor(request.taskId))) {
        fail('DELIVERY_TASK_ROOT_MISMATCH', 'Delivery taskRoot differs from the trusted task boundary')
      }
      if (signal.aborted) fail('DELIVERY_CANCELLED', 'Delivery was cancelled')

      const state = await options.getState(request.taskId)
      if (state.taskId !== request.taskId) fail('DELIVERY_STATE_MISMATCH', 'Workflow state belongs to another task')
      if (state.stages[request.stageId] === undefined) fail('DELIVERY_STAGE_UNKNOWN', 'Delivery stage is absent from workflow state')
      const manifestRef = request.artifacts.find(artifact => artifact.mediaType === MANIFEST_MEDIA_TYPE)
      if (manifestRef === undefined) fail('DELIVERY_MANIFEST_REQUIRED', 'Candidate manifest is required')
      const manifestContents = await readVerifiedFile(request.taskRoot, manifestRef, 'DELIVERY_ARTIFACT_MISMATCH')
      const manifest = parseManifest(manifestContents)
      if ('runId' in manifest && manifest.runId !== request.runId) {
        fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest run does not match the delivery request')
      }
      const candidateRun = 'runId' in manifest ? manifest.runId : manifest.candidateVersion
      const selectValidation = async (current: WorkflowState): Promise<ArtifactRecord> => {
        const validationRefs = current.artifacts.filter(artifact => {
          if (artifact.mediaType !== VALIDATION_MEDIA_TYPE) return false
          if (artifact.path === VALIDATION_PATH) return true
          const parts = artifact.path.split('/')
          return (parts.length === 4 || parts.length === 5)
            && parts[0] === 'output' && parts[1] === 'acceptance' && parts[2] === candidateRun
            && parts.at(-1) === 'validation.json'
            && parts.slice(2, -1).every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/u.test(part))
        })
        if (validationRefs.length === 0) fail('DELIVERY_VALIDATION_REQUIRED', 'A validation artifact is required')
        let validationRef: ArtifactRecord | undefined
        for (const artifact of validationRefs.reverse()) {
          const contents = await readVerifiedFile(request.taskRoot, artifact, 'DELIVERY_VALIDATION_STALE')
          if (contents.byteLength !== artifact.bytes) fail('DELIVERY_VALIDATION_STALE', 'Validation artifact size changed')
          const validation = parseValidation(contents)
          if (validation.candidateManifestSha256 !== digest(manifestContents)) continue
          if (validation.planVersion !== undefined && validation.planVersion !== current.planVersion) {
            fail('DELIVERY_VALIDATION_STALE', 'Validation does not cover the current plan')
          }
          if (validation.status !== 'passed') fail('DELIVERY_VALIDATION_FAILED', 'Delivery validation did not pass')
          validationRef = artifact
          break
        }
        if (validationRef === undefined) fail('DELIVERY_VALIDATION_STALE', 'Validation does not cover this candidate manifest')
        return validationRef
      }
      const validationRef = await selectValidation(state)
      const assertCurrentValidation = async (): Promise<void> => {
        const current = await options.getState(request.taskId)
        if (current.planVersion !== state.planVersion) fail('DELIVERY_VALIDATION_STALE', 'Plan changed during publication')
        const selected = await selectValidation(current)
        if (selected.path !== validationRef.path || selected.sha256 !== validationRef.sha256) {
          fail('DELIVERY_VALIDATION_STALE', 'Latest candidate validation changed during publication')
        }
      }
      const sourcePrefix = candidatePrefix(manifest)
      const files = manifestFiles(manifest)
      const requested = new Map(request.artifacts.map(artifact => [artifact.path, artifact]))
      if (requested.size !== request.artifacts.length) {
        fail('DELIVERY_ARTIFACT_MISMATCH', 'Delivery request contains duplicate artifact paths')
      }
      if (!manifestRef.path.startsWith(sourcePrefix)) {
        fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest is outside its declared version')
      }
      for (const entry of files) {
        const artifact = requested.get(entry.path)
        if (
          artifact === undefined
          || artifact.sha256 !== entry.sha256
          || artifact.mediaType !== entry.mediaType
          || !entry.path.startsWith(sourcePrefix)
        ) {
          fail('DELIVERY_ARTIFACT_MISMATCH', `Manifest entry is not exactly requested: ${entry.path}`)
        }
      }
      if (requested.size !== files.length + 1) {
        fail('DELIVERY_ARTIFACT_MISMATCH', 'Requested artifacts differ from the candidate manifest')
      }

      for (const artifact of request.artifacts) {
        if (!artifact.path.startsWith(sourcePrefix)) {
          fail('DELIVERY_ARTIFACT_MISMATCH', `Artifact is outside the candidate version: ${artifact.path}`)
        }
        const contents = await readVerifiedFile(request.taskRoot, artifact, 'DELIVERY_ARTIFACT_MISMATCH')
        const manifestEntry = files.find(entry => entry.path === artifact.path)
        if (manifestEntry !== undefined && contents.byteLength !== manifestEntry.bytes) {
          fail('DELIVERY_ARTIFACT_MISMATCH', `Artifact size changed: ${artifact.path}`)
        }
      }

      const lifecycle = appendWorkflowEvents !== undefined && requestApproval !== undefined
        ? new DeliveryLifecycle({ appendWorkflowEvents, requestApproval, getState: options.getState, now }, request, signal)
        : undefined
      const publication = await acquireDeliveryPublication(request.taskRoot)
      try {
        await publication.assertIndexBoundary()
        const approval = createDeliveryApprovalRequest(request)
        if (lifecycle !== undefined) {
          await lifecycle.approve(approval, state)
        } else {
          const authorization = authorizeTool(approval, state)
          if (authorization === 'ask') fail('DELIVERY_APPROVAL_REQUIRED', 'Exact delivery approval is required')
          if (authorization === 'deny') fail('DELIVERY_APPROVAL_MISMATCH', 'Recorded delivery approval does not match')
        }
        if (signal.aborted) fail('DELIVERY_CANCELLED', 'Delivery was cancelled')
        await assertCurrentValidation()

        const finalRoot = path.join(request.taskRoot, 'output', 'final')
        const version = await finalVersion(finalRoot, manifest)
        const targetRoot = path.join(finalRoot, version)
        if (await pathExists(targetRoot)) fail('DELIVERY_FINAL_EXISTS', 'Final delivery version already exists')
        const realTaskRoot = await realpath(request.taskRoot)
        if (!pathIsContained(realTaskRoot, await realpath(path.dirname(finalRoot)))) {
          fail('DELIVERY_PATH_ESCAPE', 'Output directory resolves outside taskRoot')
        }
        await mkdir(finalRoot, { recursive: true })
        const realFinalRoot = await realpath(finalRoot)
        if (!pathIsContained(realTaskRoot, realFinalRoot)) {
          fail('DELIVERY_PATH_ESCAPE', 'Final delivery directory resolves outside taskRoot')
        }
        const stagingRoot = path.join(finalRoot, `.${version}.${randomUUID()}.tmp`)
        const workflowRoot = publication.workflowRoot
        const workflowIndex = path.join(workflowRoot, 'artifact-index.jsonl')
        const workflowIndexTemp = path.join(workflowRoot, `.artifact-index.${randomUUID()}.tmp`)
        const createdAt = now()
        const published: ArtifactRecord[] = []
        let finalPublished = false
        let indexPublished = false
        let previousIndex: Buffer | undefined
        try {
          await mkdir(stagingRoot, { recursive: false })
          for (const artifact of request.artifacts) {
            if (signal.aborted) fail('DELIVERY_CANCELLED', 'Delivery was cancelled')
            const relative = artifact.path.slice(sourcePrefix.length)
            if (relative.length === 0) fail('DELIVERY_ARTIFACT_MISMATCH', 'Candidate artifact path is incomplete')
            const destination = path.join(stagingRoot, ...relative.split('/'))
            await mkdir(path.dirname(destination), { recursive: true })
            const refreshed = await readVerifiedFile(request.taskRoot, artifact, 'DELIVERY_ARTIFACT_MISMATCH')
            const manifestEntry = files.find(entry => entry.path === artifact.path)
            if (manifestEntry !== undefined && refreshed.byteLength !== manifestEntry.bytes) {
              fail('DELIVERY_ARTIFACT_MISMATCH', `Artifact size changed: ${artifact.path}`)
            }
            await writeFile(destination, refreshed, { flag: 'wx' })
            const finalPath = `output/final/${version}/${relative}`
            published.push(finalRecord(finalPath, refreshed, artifact.mediaType, createdAt))
          }
          const indexValue = {
            schemaVersion: '1.0',
            candidateVersion: version,
            runId: 'runId' in manifest ? manifest.runId : request.runId,
            createdAt,
            artifacts: published,
          }
          const indexContents = Buffer.from(`${JSON.stringify(indexValue, null, 2)}\n`, 'utf8')
          await writeFile(path.join(stagingRoot, 'artifact-index.json'), indexContents, { flag: 'wx' })
          published.push(finalRecord(
            `output/final/${version}/artifact-index.json`,
            indexContents,
            'application/vnd.da.artifact-index+json',
            createdAt,
          ))
          await mkdir(workflowRoot, { recursive: true })
          await publication.assertIndexBoundary()
          try { previousIndex = await readFile(workflowIndex) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
          const globalIndexEntry = Buffer.from(`${JSON.stringify({ schemaVersion: '1.0', runId: 'runId' in manifest ? manifest.runId : request.runId, candidateManifestSha256: digest(manifestContents), version, createdAt, artifacts: published })}\n`, 'utf8')
          await writeFile(workflowIndexTemp, Buffer.concat([previousIndex ?? Buffer.alloc(0), globalIndexEntry]), { flag: 'wx' })
          await assertCurrentValidation()
          if (signal.aborted) fail('DELIVERY_CANCELLED', 'Delivery was cancelled')
          await rename(stagingRoot, targetRoot)
          finalPublished = true
          await rename(workflowIndexTemp, workflowIndex)
          indexPublished = true
          await lifecycle?.complete(published)
        } catch (error) {
          await rm(stagingRoot, { recursive: true, force: true })
          await rm(workflowIndexTemp, { force: true })
          if (finalPublished) await rm(targetRoot, { recursive: true, force: true })
          if (indexPublished) {
            if (previousIndex === undefined) await rm(workflowIndex, { force: true })
            else {
              const restore = path.join(workflowRoot, `.artifact-index.${randomUUID()}.restore`)
              await writeFile(restore, previousIndex, { flag: 'wx' })
              await rename(restore, workflowIndex)
            }
          }
          throw error
        }
        return { published }
      } catch (error) {
        try { await lifecycle?.fail() }
        catch { /* Preserve the original failure if the event store is unavailable. */ }
        throw error
      } finally {
        await publication.release()
      }
    },
  }
}
