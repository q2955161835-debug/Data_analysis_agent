import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'


function fail(code, detail = '') {
  process.stderr.write(`${code}${detail ? `: ${detail}` : ''}\n`)
  process.exit(2)
}


function parseArgs(argv) {
  const values = new Map()
  let dryRun = false
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--dry-run') {
      dryRun = true
      continue
    }
    if (!['--surface', '--profile', '--bundle-source'].includes(token)) fail('UNKNOWN_ARGUMENT', token)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) fail('ARGUMENT_VALUE_REQUIRED', token)
    values.set(token, value)
    index += 1
  }
  return {
    surface: values.get('--surface'),
    profile: values.get('--profile'),
    bundleSource: values.get('--bundle-source'),
    dryRun,
  }
}


function validate(options) {
  if (options.surface !== 'web' && options.surface !== 'headless') fail('SURFACE_INVALID')
  if (typeof options.profile !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(options.profile)) {
    fail('PROFILE_NAME_INVALID')
  }
  if (typeof options.bundleSource !== 'string' || options.bundleSource.trim().length === 0) {
    fail('BUNDLE_SOURCE_REQUIRED')
  }
  if (options.bundleSource.startsWith('workspace:') || /[\r\n]/u.test(options.bundleSource)) {
    fail('BUNDLE_SOURCE_NOT_DISTRIBUTABLE')
  }
  if (typeof process.env.DSH_HOME !== 'string' || process.env.DSH_HOME.trim().length === 0) {
    fail('DSH_HOME_REQUIRED')
  }
}


function renderManifest(surface, bundleSource) {
  const url = new URL(`../packages/profile-data-analysis/profile/${surface}.package.template.json`, import.meta.url)
  const manifest = JSON.parse(readFileSync(url, 'utf8'))
  manifest.dependencies['@data-analysis-agent/profile'] = bundleSource
  return manifest
}


function atomicWrite(filename, content) {
  const temporary = `${filename}.${randomUUID()}.tmp`
  writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' })
  renameSync(temporary, filename)
}


const options = parseArgs(process.argv.slice(2))
validate(options)
const dshHome = path.resolve(process.env.DSH_HOME)
const profileDir = path.resolve(dshHome, 'profiles', options.profile)
const profilesRoot = path.resolve(dshHome, 'profiles')
if (profileDir === profilesRoot || !profileDir.startsWith(`${profilesRoot}${path.sep}`)) fail('PROFILE_PATH_INVALID')

const targetFiles = [
  path.join(profileDir, 'package.json'),
  path.join(profileDir, 'cordis.patch.yml'),
  path.join(profileDir, 'pnpm-workspace.yaml'),
]
const report = {
  schemaVersion: '1.0',
  surface: options.surface,
  profile: options.profile,
  dryRun: options.dryRun,
  targetFiles,
}

if (options.dryRun) {
  process.stdout.write(`${JSON.stringify(report)}\n`)
  process.exit(0)
}

if (targetFiles.some(existsSync)) fail('PROFILE_TARGET_EXISTS', profileDir)
mkdirSync(profileDir, { recursive: true })
atomicWrite(targetFiles[0], `${JSON.stringify(renderManifest(options.surface, options.bundleSource), null, 2)}\n`)
atomicWrite(targetFiles[1], '# User overrides for the Data Analysis profile.\n[]\n')
atomicWrite(targetFiles[2], 'packages:\n  - .\n')
process.stdout.write(`${JSON.stringify(report)}\n`)
