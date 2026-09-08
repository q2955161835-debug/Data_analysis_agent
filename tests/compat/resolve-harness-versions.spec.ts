import path from 'node:path'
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
    const projectRoot = path.resolve('try/isolated-project')
    const channelRoot = compatibilityChannelRoot('previous-1', projectRoot)
    expect(channelRoot).toBe(path.join(projectRoot, 'try', 'compat', 'previous-1'))
    expect(() => compatibilityChannelRoot('../outside', projectRoot)).toThrow('COMPAT_CHANNEL_INVALID')
  })

  test('uses common stable releases exclusively when any common stable history exists', () => {
    const releases = {
      '0.1.0-rc.9': { tarball: 'https://registry.example/rc.tgz' },
      '0.1.0': { tarball: 'https://registry.example/stable1.tgz' },
      '0.1.1': { tarball: 'https://registry.example/stable2.tgz' },
      '0.2.0': { tarball: 'https://registry.example/stable3.tgz' },
    }
    const times = Object.fromEntries(Object.keys(releases).map((version, index) => [
      version, `2026-05-0${index + 1}T00:00:00.000Z`,
    ]))

    expect(selectCompatibleVersions([catalog(releases, times), catalog(releases, times), catalog(releases, times)])).toEqual([
      '0.2.0', '0.1.1', '0.1.0',
    ])
  })

  test('uses RC history only when stable versions are absent and does not let alpha or beta outrank RC', () => {
    const prereleases = {
      '0.1.0-alpha.9': { tarball: 'https://registry.example/alpha.tgz' },
      '0.1.0-beta.9': { tarball: 'https://registry.example/beta.tgz' },
      '0.1.0-rc.2': { tarball: 'https://registry.example/rc2.tgz' },
      '0.1.0-rc.3': { tarball: 'https://registry.example/rc3.tgz' },
      '0.1.0-rc.6': { tarball: 'https://registry.example/rc6.tgz' },
    }
    const times = Object.fromEntries(Object.keys(prereleases).map((version, index) => [
      version, `2026-06-0${index + 1}T00:00:00.000Z`,
    ]))

    expect(selectCompatibleVersions([catalog(prereleases, times), catalog(prereleases, times), catalog(prereleases, times)])).toEqual([
      '0.1.0-rc.6', '0.1.0-rc.3', '0.1.0-rc.2',
    ])
  })

  test('does not fill an insufficient stable history with release candidates', () => {
    const releases = {
      '0.1.0-rc.9': { tarball: 'https://registry.example/rc.tgz' },
      '0.1.0': { tarball: 'https://registry.example/stable1.tgz' },
      '0.1.1': { tarball: 'https://registry.example/stable2.tgz' },
    }
    const times = Object.fromEntries(Object.keys(releases).map((version, index) => [
      version, `2026-07-0${index + 1}T00:00:00.000Z`,
    ]))

    expect(() => selectCompatibleVersions([catalog(releases, times), catalog(releases, times), catalog(releases, times)]))
      .toThrow('HARNESS_VERSION_HISTORY_INSUFFICIENT')
  })
})
