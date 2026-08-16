import { describe, expect, test } from 'vitest'

import { compatibilityChannelRoot } from '../../scripts/compat-install.mjs'
import { selectCompatibleVersions } from '../../scripts/resolve-harness-versions.mjs'


type VersionEntry = { tarball?: string; yanked?: boolean }


function catalog(entries: Record<string, VersionEntry>, time: Record<string, string> = {}): Record<string, unknown> {
  return {
    versions: Object.fromEntries(Object.entries(entries).map(([version, entry]) => [
      version,
      { dist: entry.tarball === undefined ? undefined : { tarball: entry.tarball }, yanked: entry.yanked },
    ])),
    time,
  }
}


const publishedAt = {
  '0.0.1-rc.5': '2026-01-01T00:00:00.000Z',
  '0.1.0-rc.2': '2026-02-01T00:00:00.000Z',
  '0.1.0-rc.3': '2026-03-01T00:00:00.000Z',
  '0.1.0-rc.6': '2026-04-01T00:00:00.000Z',
}


describe('Harness registry version resolution', () => {
  test('selects the three newest common published versions from unordered prerelease catalogs', () => {
    const common = {
      '0.0.1-rc.5': { tarball: 'https://registry.example/old.tgz' },
      '0.1.0-rc.2': { tarball: 'https://registry.example/rc2.tgz' },
      '0.1.0-rc.3': { tarball: 'https://registry.example/rc3.tgz' },
      '0.1.0-rc.6': { tarball: 'https://registry.example/rc6.tgz' },
    }
    const catalogs = [
      catalog({ '0.1.0-rc.3': common['0.1.0-rc.3'], '0.1.0-rc.6': common['0.1.0-rc.6'], '0.0.1-rc.5': common['0.0.1-rc.5'], '0.1.0-rc.2': common['0.1.0-rc.2'] }, publishedAt),
      catalog(common, publishedAt),
      catalog(common, publishedAt),
    ]

    expect(selectCompatibleVersions(catalogs)).toEqual(['0.1.0-rc.6', '0.1.0-rc.3', '0.1.0-rc.2'])
  })

  test('excludes yanked entries and releases missing a tarball or publish timestamp', () => {
    const source = {
      '0.0.1-rc.5': { tarball: 'https://registry.example/old.tgz' },
      '0.1.0-rc.2': { tarball: 'https://registry.example/rc2.tgz' },
      '0.1.0-rc.3': { tarball: 'https://registry.example/rc3.tgz' },
      '0.1.0-rc.6': { tarball: 'https://registry.example/rc6.tgz' },
    }
    const yanked = catalog({ ...source, '0.1.0-rc.6': { ...source['0.1.0-rc.6'], yanked: true } }, publishedAt)
    const noTarball = catalog({ ...source, '0.1.0-rc.3': { tarball: undefined } }, publishedAt)
    const noTime = catalog(source, { ...publishedAt, '0.1.0-rc.2': undefined as unknown as string })

    expect(selectCompatibleVersions([catalog(source, publishedAt), yanked, catalog(source, publishedAt)])).toEqual([
      '0.1.0-rc.3', '0.1.0-rc.2', '0.0.1-rc.5',
    ])
    expect(selectCompatibleVersions([catalog(source, publishedAt), noTarball, catalog(source, publishedAt)])).toEqual([
      '0.1.0-rc.6', '0.1.0-rc.2', '0.0.1-rc.5',
    ])
    expect(selectCompatibleVersions([catalog(source, publishedAt), noTime, catalog(source, publishedAt)])).toEqual([
      '0.1.0-rc.6', '0.1.0-rc.3', '0.0.1-rc.5',
    ])
  })

  test('keeps each installation channel below the explicit compatibility root', () => {
    const channelRoot = compatibilityChannelRoot('previous-1', 'D:/isolated-project')
    expect(channelRoot).toBe('D:\\isolated-project\\try\\compat\\previous-1')
    expect(() => compatibilityChannelRoot('../outside', 'D:/isolated-project')).toThrow('COMPAT_CHANNEL_INVALID')
  })
})
