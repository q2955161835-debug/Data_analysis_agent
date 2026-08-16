import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { describe, expect, test } from 'vitest'

import { parseWorkerResponse } from '../../packages/contracts/src/index.js'

function resolvePython(): string {
  const configured = process.env.DA_PYTHON?.trim()
  if (configured) return configured

  const local = process.platform === 'win32'
    ? path.resolve('.venv', 'Scripts', 'python.exe')
    : path.resolve('.venv', 'bin', 'python')
  return existsSync(local) ? local : process.platform === 'win32' ? 'python' : 'python3'
}

describe('TypeScript and Python worker contract', () => {
  test('accepts a Python CLI error response without leaking request parameters', () => {
    const taskRoot = mkdtempSync(path.join(tmpdir(), 'da-worker-contract-'))
    const requestPath = path.join(taskRoot, 'request.json')
    const responsePath = path.join(taskRoot, 'response.json')
    const secret = 'roundtrip-secret-must-not-appear'
    writeFileSync(
      requestPath,
      JSON.stringify({
        schemaVersion: '1.0',
        taskRoot,
        stageId: 'S001-quality',
        runId: 'run-001',
        capability: 'quality',
        operation: 'quality.unknown',
        inputs: [],
        parameters: { apiKey: secret },
        outputDir: 'work/stages/S001-quality/runs/run-001',
        limits: { timeoutSeconds: 30, maxOutputBytes: 1024 },
      }),
      'utf8',
    )

    try {
      const pythonPath = path.resolve('python')
      const completed = spawnSync(
        resolvePython(),
        ['-m', 'da_worker.cli', 'run', '--request', requestPath, '--response', responsePath],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PYTHONPATH: process.env.PYTHONPATH
              ? `${pythonPath}${path.delimiter}${process.env.PYTHONPATH}`
              : pythonPath,
          },
        },
      )

      expect(completed.status, completed.stderr).toBe(0)
      expect(completed.stdout).not.toContain(secret)
      const response = parseWorkerResponse(JSON.parse(readFileSync(responsePath, 'utf8')))
      expect(response.status).toBe('error')
      expect(response.error?.code).toBe('WORKER_OPERATION_UNSUPPORTED')
    } finally {
      rmSync(taskRoot, { recursive: true, force: true })
    }
  }, 15_000)
})
