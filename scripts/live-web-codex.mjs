import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Codex drives the official UI through its in-app browser. This receipt records
// observed UI actions only; live-web independently verifies session and artifacts.
export function validateCodexUiReceipt(value, runId, surfaceSmoke) {
  if (value?.schemaVersion !== '1.0' || value?.driver !== 'codex'
    || value?.runId !== runId || value?.complete !== true) return false
  if (value.ui?.workspaceSelected !== true || value.ui?.refreshed !== true) return false
  return surfaceSmoke ? value.ui?.surfaceReady === true : value.ui?.submitted === true
}

export async function runCodexBrowser({ url, task, options, runRoot, deadline, sessionsRoot, sessionStartedAt }) {
  const runId = path.basename(runRoot)
  const evidenceFile = path.join(runRoot, 'ui-evidence.json')
  const connection = {
    schemaVersion: '1.0', driver: 'codex', runId, url, ...task,
    surfaceSmoke: options.surfaceSmoke, deadline, sessionsRoot, sessionStartedAt, evidenceFile,
  }
  await writeFile(path.join(runRoot, 'browser-connection.json'), `${JSON.stringify(connection, null, 2)}\n`, { flag: 'wx' })
  process.stdout.write(`LIVE_WEB_CODEX_READY ${JSON.stringify(connection)}\n`)
  while (Date.now() < deadline) {
    let value
    try { value = JSON.parse((await readFile(evidenceFile, 'utf8')).replace(/^\uFEFF/u, '')) } catch (error) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw new Error('LIVE_WEB_UI_EVIDENCE_INVALID')
    }
    if (value?.complete === true) {
      if (!validateCodexUiReceipt(value, runId, options.surfaceSmoke)) throw new Error('LIVE_WEB_UI_EVIDENCE_INVALID')
      return
    }
    if (value?.runId === runId && value?.abort === true) throw new Error('LIVE_WEB_CODEX_ABORTED')
    await delay(Math.min(250, Math.max(1, deadline - Date.now())))
  }
  throw new Error('LIVE_WEB_TOTAL_TIMEOUT')
}
