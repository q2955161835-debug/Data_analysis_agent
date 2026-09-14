export type HarnessGeneration = 'current-0.1' | 'legacy-0.0' | 'unknown'


export interface HarnessVersionClassification {
  raw: string
  generation: HarnessGeneration
  supported: boolean
  prerelease: boolean
}


export function classifyHarnessVersion(version: string): HarnessVersionClassification {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u.exec(version)
  if (!match) return { raw: version, generation: 'unknown', supported: false, prerelease: false }
  const major = Number(match[1])
  const minor = Number(match[2])
  const prerelease = match[4] !== undefined
  if (major === 0 && minor === 1) {
    return { raw: version, generation: 'current-0.1', supported: true, prerelease }
  }
  if (major === 0 && minor === 0) {
    return { raw: version, generation: 'legacy-0.0', supported: true, prerelease }
  }
  return { raw: version, generation: 'unknown', supported: false, prerelease }
}
