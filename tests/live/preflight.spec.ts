import { createServer } from 'node:http'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'

import { describe, expect, test } from 'vitest'


function runDoctor(args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve('scripts/doctor.mjs'), ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('exit', status => resolve({ status, stdout, stderr }))
  })
}


describe('live DeepSeek preflight', () => {
  test('fails closed on an unreachable local provider without serializing the environment value', () => {
    const sentinel = 'deepseek-preflight-sentinel-must-not-leak'
    const result = spawnSync(process.execPath, [path.resolve('scripts/doctor.mjs'), '--require-live-deepseek'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: sentinel,
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:1',
      },
    })

    expect(result.status).toBe(4)
    expect(`${result.stdout}${result.stderr}`).toContain('LIVE_DEEPSEEK_CONNECTION_FAILED')
    expect(`${result.stdout}${result.stderr}`).not.toContain(sentinel)
  })

  test('reports a missing credential with its dedicated exit code', () => {
    const result = spawnSync(process.execPath, [path.resolve('scripts/doctor.mjs'), '--require-live-deepseek'], {
      encoding: 'utf8',
      env: { ...process.env, DEEPSEEK_API_KEY: '' },
    })

    expect(result.status).toBe(3)
    expect(`${result.stdout}${result.stderr}`).toContain('LIVE_DEEPSEEK_CREDENTIAL_MISSING')
  })

  test('uses the Harness local Credential Service and reports model and latency in the default output', async () => {
    const sentinel = ['deepseek', 'preflight', 'success', 'sentinel'].join('-')
    const credentialHome = path.resolve('try', `live-preflight-credentials-${process.pid}-${Date.now()}`)
    mkdirSync(credentialHome, { recursive: true })
    writeFileSync(path.join(credentialHome, '.credentials.yaml'), `DEEPSEEK_API_KEY: ${JSON.stringify(sentinel)}\n`, 'utf8')
    let calls = 0
    let requestBody = ''
    const server = createServer((request, response) => {
      calls += 1
      request.setEncoding('utf8')
      request.on('data', chunk => { requestBody += chunk })
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}',
          '',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          '',
          'data: [DONE]',
          '',
          '',
        ].join('\n'))
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('test server has no TCP address')
      const result = await runDoctor(['--require-live-deepseek'], {
        ...process.env,
        DEEPSEEK_API_KEY: '',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
        DSH_HOME: credentialHome,
      })

      expect(result.status, `${result.stderr}; calls=${calls}; requestBytes=${requestBody.length}`).toBe(0)
      expect(`${result.stdout}${result.stderr}`).not.toContain(sentinel)
      expect(result.stdout).toContain('deepseek configured: true')
      expect(result.stdout).toContain('model: deepseek-v4-flash')
      expect(result.stdout).toMatch(/latency ms: \d+/u)
      expect(calls).toBe(1)
      const body = JSON.parse(requestBody) as { max_tokens?: number; tools?: unknown; messages?: Array<{ role?: string }> }
      expect(body.max_tokens).toBe(8)
      expect(body.tools).toBeUndefined()
      expect(body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'user' })]))
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      rmSync(credentialHome, { recursive: true, force: true })
    }
  })

  test('secret scanner reports only the matching file and safe rule name', () => {
    const sentinel = ['secret', 'scanner', 'sentinel', Date.now()].join('-')
    const fixtureRoot = path.resolve('try', 'secret-scan-test')
    const fixture = path.join(fixtureRoot, `${sentinel}.log`)
    const runtimeFixture = path.join(fixtureRoot, 'runtime', 'probe.log')
    const sourceFixture = path.join(fixtureRoot, 'source', 'probe.log')
    mkdirSync(fixtureRoot, { recursive: true })
    mkdirSync(path.dirname(runtimeFixture), { recursive: true })
    mkdirSync(path.dirname(sourceFixture), { recursive: true })
    writeFileSync(fixture, `unsafe=${sentinel}\n`, 'utf8')
    writeFileSync(runtimeFixture, `unsafe=${sentinel}\n`, 'utf8')
    writeFileSync(sourceFixture, `unsafe=${sentinel}\n`, 'utf8')
    try {
      const result = spawnSync(process.execPath, [path.resolve('scripts/assert-no-secret-leak.mjs')], {
        encoding: 'utf8',
        env: { ...process.env, DEEPSEEK_API_KEY: '', SECRET_SCAN_SENTINEL: sentinel },
      })
      const output = `${result.stdout}${result.stderr}`
      expect(result.status).toBe(1)
      expect(output).toContain('exact-secret')
      expect(output).toContain('try/secret-scan-test/runtime/probe.log')
      expect(output).toContain('try/secret-scan-test/source/probe.log')
      expect(output).not.toContain(sentinel)
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })

  test('secret scanner catches non-placeholder password/token/secret assignments', () => {
    const fixtureRoot = path.resolve('try', 'secret-scan-generic-test')
    const fixture = path.join(fixtureRoot, 'assignment.log')
    const assignmentName = ['SERVICE', 'TOKEN'].join('_')
    const unsafeValue = ['opaque', 'runtime', 'value'].join('-')
    mkdirSync(fixtureRoot, { recursive: true })
    writeFileSync(fixture, `${assignmentName}=${unsafeValue}\n`, 'utf8')
    try {
      const unsafe = spawnSync(process.execPath, [path.resolve('scripts/assert-no-secret-leak.mjs')], {
        encoding: 'utf8',
        env: { ...process.env, DEEPSEEK_API_KEY: '', SECRET_SCAN_SENTINEL: '' },
      })
      expect(`${unsafe.stdout}${unsafe.stderr}`).toContain('generic-secret-assignment')
      expect(unsafe.status).toBe(1)

      writeFileSync(fixture, `${assignmentName}=placeholder\n`, 'utf8')
      const placeholder = spawnSync(process.execPath, [path.resolve('scripts/assert-no-secret-leak.mjs')], {
        encoding: 'utf8',
        env: { ...process.env, DEEPSEEK_API_KEY: '', SECRET_SCAN_SENTINEL: '' },
      })
      expect(placeholder.status, `${placeholder.stdout}${placeholder.stderr}`).toBe(0)
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })
})
