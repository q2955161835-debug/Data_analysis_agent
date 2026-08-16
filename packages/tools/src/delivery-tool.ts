import { createHash, randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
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
  now?(): string
}


interface CandidateFile {
  path: string
  sha256: string
  bytes: number
  mediaType: string
}


interface CandidateManifest {
  schemaVersion: '1.0'
  candidateVersion: string
  files: CandidateFile[]
}


function fail(code: string, message: string): never {
  throw new DataAnalysisToolError(code, message)
}


function equivalentPath(left: string, right: string): boolean {
  return path.resolve(left).replaceAll('/', '\\').toLowerCase()
    === path.resolve(right).replaceAll('/', '\\').toLowerCase()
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


function parseManifest(value: Buffer): CandidateManifest {
  let parsed: unknown
  try { parsed = JSON.parse(value.toString('utf8')) }
  catch { return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest is not valid JSON') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest must be an object')
  }
  const source = parsed as Record<string, unknown>
  if (source.schemaVersion !== '1.0' || typeof source.candidateVersion !== 'string' || !IDENTIFIER.test(source.candidateVersion)) {
    return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest version is invalid')
  }
  if (!Array.isArray(source.files)) return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest files are required')
  const files = source.files.map((value): CandidateFile => {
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
    ) {
      return fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest file metadata is invalid')
    }
    assertRelativeArtifactPath(file.path)
    return {
      path: file.path,
      sha256: file.sha256,
      bytes: file.bytes as number,
      mediaType: file.mediaType,
    }
  })
  return { schemaVersion: '1.0', candidateVersion: source.candidateVersion, files }
}


function parseValidation(value: Buffer): { status: 'pass' | 'fail'; candidateManifestSha256: string } {
  let parsed: unknown
  try { parsed = JSON.parse(value.toString('utf8')) }
  catch { return fail('DELIVERY_VALIDATION_INVALID', 'Validation artifact is not valid JSON') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('DELIVERY_VALIDATION_INVALID', 'Validation artifact must be an object')
  }
  const source = parsed as Record<string, unknown>
  if (
    source.schemaVersion !== '1.0'
    || (source.status !== 'pass' && source.status !== 'fail')
    || typeof source.candidateManifestSha256 !== 'string'
    || !SHA256.test(source.candidateManifestSha256)
    || !Array.isArray(source.checks)
  ) {
    return fail('DELIVERY_VALIDATION_INVALID', 'Validation artifact schema is invalid')
  }
  return {
    status: source.status,
    candidateManifestSha256: source.candidateManifestSha256,
  }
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
      const validationRef = state.artifacts.find(artifact =>
        artifact.path === VALIDATION_PATH && artifact.mediaType === VALIDATION_MEDIA_TYPE,
      )
      if (validationRef === undefined) fail('DELIVERY_VALIDATION_REQUIRED', 'A validation artifact is required')
      const validationContents = await readVerifiedFile(request.taskRoot, validationRef, 'DELIVERY_VALIDATION_STALE')
      if (validationContents.byteLength !== validationRef.bytes) {
        fail('DELIVERY_VALIDATION_STALE', 'Validation artifact size changed')
      }
      const validation = parseValidation(validationContents)
      if (validation.status !== 'pass') fail('DELIVERY_VALIDATION_FAILED', 'Delivery validation did not pass')

      const manifestRef = request.artifacts.find(artifact => artifact.mediaType === MANIFEST_MEDIA_TYPE)
      if (manifestRef === undefined) fail('DELIVERY_MANIFEST_REQUIRED', 'Candidate manifest is required')
      const manifestContents = await readVerifiedFile(request.taskRoot, manifestRef, 'DELIVERY_ARTIFACT_MISMATCH')
      if (digest(manifestContents) !== validation.candidateManifestSha256) {
        fail('DELIVERY_VALIDATION_STALE', 'Validation does not cover this candidate manifest')
      }
      const manifest = parseManifest(manifestContents)
      const candidatePrefix = `output/candidate/${manifest.candidateVersion}/`
      const requested = new Map(request.artifacts.map(artifact => [artifact.path, artifact]))
      if (requested.size !== request.artifacts.length) {
        fail('DELIVERY_ARTIFACT_MISMATCH', 'Delivery request contains duplicate artifact paths')
      }
      if (!manifestRef.path.startsWith(candidatePrefix)) {
        fail('DELIVERY_MANIFEST_INVALID', 'Candidate manifest is outside its declared version')
      }
      for (const entry of manifest.files) {
        const artifact = requested.get(entry.path)
        if (
          artifact === undefined
          || artifact.sha256 !== entry.sha256
          || artifact.mediaType !== entry.mediaType
          || !entry.path.startsWith(candidatePrefix)
        ) {
          fail('DELIVERY_ARTIFACT_MISMATCH', `Manifest entry is not exactly requested: ${entry.path}`)
        }
      }
      if (requested.size !== manifest.files.length + 1) {
        fail('DELIVERY_ARTIFACT_MISMATCH', 'Requested artifacts differ from the candidate manifest')
      }

      const sourceContents = new Map<string, Buffer>()
      for (const artifact of request.artifacts) {
        if (!artifact.path.startsWith(candidatePrefix)) {
          fail('DELIVERY_ARTIFACT_MISMATCH', `Artifact is outside the candidate version: ${artifact.path}`)
        }
        const contents = await readVerifiedFile(request.taskRoot, artifact, 'DELIVERY_ARTIFACT_MISMATCH')
        const manifestEntry = manifest.files.find(entry => entry.path === artifact.path)
        if (manifestEntry !== undefined && contents.byteLength !== manifestEntry.bytes) {
          fail('DELIVERY_ARTIFACT_MISMATCH', `Artifact size changed: ${artifact.path}`)
        }
        sourceContents.set(artifact.path, contents)
      }

      const authorization = authorizeTool(createDeliveryApprovalRequest(request), state)
      if (authorization === 'ask') fail('DELIVERY_APPROVAL_REQUIRED', 'Exact delivery approval is required')
      if (authorization === 'deny') fail('DELIVERY_APPROVAL_MISMATCH', 'Recorded delivery approval does not match')
      if (signal.aborted) fail('DELIVERY_CANCELLED', 'Delivery was cancelled')

      const finalRoot = path.join(request.taskRoot, 'output', 'final')
      const targetRoot = path.join(finalRoot, manifest.candidateVersion)
      if (await pathExists(targetRoot)) fail('DELIVERY_FINAL_EXISTS', 'Final delivery version already exists')
      await mkdir(finalRoot, { recursive: true })
      const [realTaskRoot, realFinalRoot] = await Promise.all([
        realpath(request.taskRoot),
        realpath(finalRoot),
      ])
      if (!pathIsContained(realTaskRoot, realFinalRoot)) {
        fail('DELIVERY_PATH_ESCAPE', 'Final delivery directory resolves outside taskRoot')
      }
      const stagingRoot = path.join(finalRoot, `.${manifest.candidateVersion}.${randomUUID()}.tmp`)
      const createdAt = options.now?.() ?? new Date().toISOString()
      const published: ArtifactRecord[] = []
      try {
        await mkdir(stagingRoot, { recursive: false })
        for (const artifact of request.artifacts) {
          if (signal.aborted) fail('DELIVERY_CANCELLED', 'Delivery was cancelled')
          const relative = artifact.path.slice(candidatePrefix.length)
          if (relative.length === 0) fail('DELIVERY_ARTIFACT_MISMATCH', 'Candidate artifact path is incomplete')
          const destination = path.join(stagingRoot, ...relative.split('/'))
          await mkdir(path.dirname(destination), { recursive: true })
          const source = path.join(request.taskRoot, ...artifact.path.split('/'))
          await copyFile(source, destination)
          const finalPath = `output/final/${manifest.candidateVersion}/${relative}`
          published.push(finalRecord(finalPath, sourceContents.get(artifact.path)!, artifact.mediaType, createdAt))
        }
        const indexValue = {
          schemaVersion: '1.0',
          candidateVersion: manifest.candidateVersion,
          createdAt,
          artifacts: published,
        }
        const indexContents = Buffer.from(`${JSON.stringify(indexValue, null, 2)}\n`, 'utf8')
        await writeFile(path.join(stagingRoot, 'artifact-index.json'), indexContents, { flag: 'wx' })
        published.push(finalRecord(
          `output/final/${manifest.candidateVersion}/artifact-index.json`,
          indexContents,
          'application/vnd.da.artifact-index+json',
          createdAt,
        ))
        await rename(stagingRoot, targetRoot)
      } catch (error) {
        await rm(stagingRoot, { recursive: true, force: true })
        throw error
      }
      return { published }
    },
  }
}
