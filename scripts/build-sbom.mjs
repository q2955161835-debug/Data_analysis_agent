import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'packages/profile-data-analysis/package.json'))
const { load } = require('js-yaml')
export const json = filename => JSON.parse(readFileSync(filename, 'utf8'))
export const sha256 = data => createHash('sha256').update(data).digest('hex')
export const python = () => process.env.DA_PYTHON ?? path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 80 * 1024 * 1024, ...options })
  if (result.error || result.status !== 0) throw new Error(`RELEASE_COMMAND_FAILED: ${path.basename(command)} ${args[0]}\n${(result.stderr || result.stdout || result.error?.message || '').slice(-12000)}`)
  return result.stdout.trim()
}

export function resolvePackage(name, from) {
  let directory = from
  while (true) {
    const candidate = path.join(directory, 'node_modules', name)
    if (existsSync(path.join(candidate, 'package.json'))) return realpathSync(candidate)
    const parent = path.dirname(directory)
    if (parent === directory) throw new Error(`PACKAGE_DEPENDENCY_MISSING: ${name}`)
    directory = parent
  }
}

export function dependencyGraph(projectRoot = root) {
  const rootPackage = json(path.join(projectRoot, 'package.json'))
  const profile = json(path.join(projectRoot, 'packages/profile-data-analysis/package.json'))
  const runtimeRoots = Object.keys(rootPackage.devDependencies).filter(name => name.startsWith('@deepseek-ai/'))
  runtimeRoots.push(...Object.keys(profile.dependencies).filter(name => !name.startsWith('@data-analysis-agent/')), 'ajv')
  const nodes = new Map()
  const visit = directory => {
    const metadata = json(path.join(directory, 'package.json'))
    const key = `${metadata.name}@${metadata.version}`
    if (nodes.has(key)) return key
    const node = { key, directory, metadata, dependencies: {}, missingOptional: [] }
    nodes.set(key, node)
    const names = new Set([...Object.keys(metadata.dependencies ?? {}), ...Object.keys(metadata.optionalDependencies ?? {}), ...Object.keys(metadata.peerDependencies ?? {})])
    for (const name of [...names].sort()) {
      let target
      try { target = resolvePackage(name, directory) }
      catch (error) {
        if (metadata.optionalDependencies?.[name] || metadata.peerDependenciesMeta?.[name]?.optional) { node.missingOptional.push(name); continue }
        throw error
      }
      node.dependencies[name] = visit(target)
    }
    return key
  }
  const roots = {}
  for (const name of [...new Set(runtimeRoots)].sort()) {
    let directory
    try { directory = resolvePackage(name, projectRoot) }
    catch { directory = resolvePackage(name, path.join(projectRoot, 'packages/profile-data-analysis')) }
    roots[name] = visit(directory)
  }
  return { roots, nodes }
}

export function fontInventory(projectRoot = root) {
  const directory = path.join(projectRoot, 'python/da_worker/assets/fonts')
  const provenance = json(path.join(directory, 'provenance.json'))
  if (provenance.file !== 'DA-Sans-SC-Regular.ttf' || provenance.license !== 'OFL-1.1') throw new Error('FONT_PROVENANCE_INVALID')
  const bytes = readFileSync(path.join(directory, provenance.file))
  if (sha256(bytes) !== provenance.sha256 || bytes.length !== provenance.bytes) throw new Error('FONT_PROVENANCE_INVALID')
  const purl = `pkg:generic/da-sans-sc@${provenance.version}`
  return {
    component: { type: 'file', name: provenance.name, version: provenance.version, purl, 'bom-ref': purl,
      licenses: [{ license: { id: 'OFL-1.1' } }], hashes: [{ alg: 'SHA-256', content: provenance.sha256 }],
      externalReferences: [{ type: 'distribution', url: provenance.sourceUrl }],
      properties: [{ name: 'data-analysis:font-source-commit', value: provenance.sourceCommit }] },
    notice: `## Font ${provenance.name}@${provenance.version}\n\nSource: ${provenance.sourceUrl}\n\n${readFileSync(path.join(directory, 'OFL.txt'), 'utf8')}\n`,
  }
}

export function buildSbom({ projectRoot = root, epoch, graph = dependencyGraph(projectRoot) } = {}) {
  const lockBytes = readFileSync(path.join(projectRoot, 'pnpm-lock.yaml'))
  const lock = load(lockBytes.toString())
  const components = [], notices = ['# Third party notices', '', 'Runtime npm dependencies and all Python lock entries. Optional npm packages unavailable on the build platform are recorded separately. Python wheel hashes retain the platform constraints of pylock.toml.', '']
  for (const node of [...graph.nodes.values()].sort((a, b) => a.key.localeCompare(b.key, 'en'))) {
    const { metadata, key, directory } = node
    const locked = lock.packages?.[key]
    if (!locked?.resolution?.integrity) throw new Error(`NPM_LOCK_ENTRY_MISSING: ${key}`)
    const license = typeof metadata.license === 'string' ? metadata.license : metadata.license?.type
    if (!license || /^(UNKNOWN|UNLICENSED|SEE LICENSE IN)/i.test(license)) throw new Error(`LICENSE_UNKNOWN: npm/${key}`)
    const purl = `pkg:npm/${metadata.name.replace('@', '%40')}@${metadata.version}`
    const [algorithm, integrity] = locked.resolution.integrity.split('-')
    components.push({ type: 'library', name: metadata.name, version: metadata.version, purl, 'bom-ref': purl, licenses: [{ license: { name: license } }], hashes: [{ alg: algorithm.toUpperCase().replace('SHA', 'SHA-'), content: Buffer.from(integrity, 'base64').toString('hex') }], ...(node.missingOptional.length ? { properties: [{ name: 'data-analysis:unavailable-optional', value: node.missingOptional.join(',') }] } : {}) })
    notices.push(`## npm ${key}`, '', `License metadata: ${license}`, '')
    for (const file of readdirSync(directory).sort()) {
      if (/^(licen[cs]e|copying|notice)([._-]|$)/i.test(file) && statSync(path.join(directory, file)).isFile()) notices.push(`### ${file}`, '', readFileSync(path.join(directory, file), 'utf8'), '')
    }
  }
  const py = JSON.parse(run(python(), [path.join(projectRoot, 'release/python_metadata.py'), projectRoot]))
  for (const { licenseText, licenseFiles, ...component } of py.components) {
    components.push(component)
    notices.push(`## Python ${component.name}@${component.version}`, '', licenseText, '')
    for (const file of licenseFiles) notices.push(`### ${file.name}`, '', file.text, '')
  }
  const font = fontInventory(projectRoot)
  components.push(font.component)
  notices.push(font.notice)
  const refs = new Map([...graph.nodes].map(([key, node]) => [key, `pkg:npm/${node.metadata.name.replace('@', '%40')}@${node.metadata.version}`]))
  const sbom = { bomFormat: 'CycloneDX', specVersion: '1.6', version: 1, metadata: { timestamp: new Date(Number(epoch) * 1000).toISOString(), component: { type: 'application', name: 'data-analysis-agent', version: json(path.join(projectRoot, 'package.json')).version }, properties: [{ name: 'data-analysis:pnpm-lock-sha256', value: sha256(lockBytes) }, { name: 'data-analysis:python-lock-sha256', value: sha256(readFileSync(path.join(projectRoot, 'python/pylock.toml'))) }, { name: 'data-analysis:python-lock-platform', value: `${process.platform};Python ${py.python}` }] }, components, dependencies: [...graph.nodes].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([key, node]) => ({ ref: refs.get(key), dependsOn: [...new Set(Object.values(node.dependencies).map(value => refs.get(value)))].sort() })) }
  return { sbom, notices: notices.join('\n'), requirements: py.requirements, graph, pythonVersion: py.python }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const epoch = process.env.SOURCE_DATE_EPOCH ?? run('git', ['show', '-s', '--format=%ct', 'HEAD'])
  const result = buildSbom({ epoch })
  const target = path.resolve(process.argv[2] ?? 'dist')
  writeFileSync(path.join(target, 'sbom.cdx.json'), JSON.stringify(result.sbom, null, 2) + '\n')
  writeFileSync(path.join(target, 'THIRD_PARTY_NOTICES.md'), result.notices)
  console.log(JSON.stringify({ components: result.sbom.components.length }))
}
