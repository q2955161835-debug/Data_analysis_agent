import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import { assertRealContained } from '../../scripts/compat-install.mjs'


let temporaryRoot: string | undefined


afterEach(async () => {
  if (temporaryRoot !== undefined) await rm(temporaryRoot, { recursive: true, force: true })
  temporaryRoot = undefined
})


describe('compatibility realpath boundaries', () => {
  test('accepts a real file in the channel and rejects a symlink escape', async () => {
    temporaryRoot = await mkdtemp(path.join(tmpdir(), 'da-compat-boundary-'))
    const compatibilityRoot = path.join(temporaryRoot, 'try', 'compat')
    const channelRoot = path.join(compatibilityRoot, 'resolved')
    const outsideRoot = path.join(temporaryRoot, 'outside')
    await mkdir(channelRoot, { recursive: true })
    await mkdir(outsideRoot, { recursive: true })
    await writeFile(path.join(channelRoot, 'inside.txt'), 'inside')
    await writeFile(path.join(outsideRoot, 'outside.txt'), 'outside')
    await symlink(outsideRoot, path.join(channelRoot, 'escaped'), process.platform === 'win32' ? 'junction' : 'dir')

    expect(assertRealContained(compatibilityRoot, path.join(channelRoot, 'inside.txt'))).toContain('inside.txt')
    expect(() => assertRealContained(compatibilityRoot, path.join(outsideRoot, 'outside.txt')))
      .toThrow('COMPAT_REALPATH_ESCAPE')
    expect(() => assertRealContained(compatibilityRoot, path.join(channelRoot, 'escaped', 'outside.txt')))
      .toThrow('COMPAT_REALPATH_ESCAPE')
  })
})
