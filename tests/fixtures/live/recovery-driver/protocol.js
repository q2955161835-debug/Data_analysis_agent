import { createHash } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

export function reasonDigest(reason) {
  return createHash('sha256').update(reason).digest('hex')
}

export async function readJson(filename) {
  return JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/u, ''))
}

export async function writeJson(filename, value) {
  const temporary = `${filename}.tmp`
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { flag: 'wx' })
  await rename(temporary, filename)
}

export async function waitForReceipt(filename, matches, { deadline, signal } = {}) {
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('LIVE_RECOVERY_CANCELLED')
    try {
      const receipt = await readJson(filename)
      if (!matches(receipt)) throw new Error('LIVE_RECOVERY_RECEIPT_INVALID')
      return receipt
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await setTimeout(100, undefined, { signal })
  }
  throw new Error('LIVE_RECOVERY_TOTAL_TIMEOUT')
}

export function protocolPath(root, name) {
  if (!path.isAbsolute(root) || !/^[a-z0-9-]+\.json$/u.test(name)) throw new Error('LIVE_RECOVERY_PROTOCOL_PATH_INVALID')
  return path.join(root, name)
}
