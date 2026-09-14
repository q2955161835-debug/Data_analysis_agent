import { copyFileSync as cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSbom, dependencyGraph, json, python, root, run, sha256 } from './build-sbom.mjs'
import { verifyPackage } from './verify-package.mjs'

function writeJson(filename, value) { writeFileSync(filename, JSON.stringify(value, null, 2) + '\n') }
export function copyTree(source, target, { thirdParty = false, firstParty = false } = {}) {
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (entry.name === 'node_modules' || entry.name === '__pycache__' || /^(?:\.git(?:$|ignore$|attributes$|modules$)|\.env|\.dsh)/.test(entry.name) || /\.(map|pyc|pyo|log|tsbuildinfo)$/.test(entry.name)) continue
    if (thirdParty && /^(tests?|__tests__|fixtures|examples|\.github|AGENTS\.md)$/i.test(entry.name)) continue
    if (firstParty && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) continue
    const from = path.join(source, entry.name), to = path.join(target, entry.name)
    if (lstatSync(from).isSymbolicLink()) throw new Error(`PACKAGE_SOURCE_LINK: ${entry.name}`)
    if (entry.isDirectory()) copyTree(from, to, { thirdParty, firstParty })
    else if (thirdParty) {
      // pnpm pack only reads bundled dependency files. Same-volume hard links
      // avoid recopying the runtime; never modify these staging files in place.
      try { linkSync(from, to) }
      catch (error) {
        // pnpm's content-addressed files can already reach NTFS's link limit.
        // Never overwrite an existing link: copy only to a still absent target.
        if (existsSync(to)) throw error
        cpSync(from, to, 1) // COPYFILE_EXCL
      }
    } else cpSync(from, to)
  }
}
function manager(args, options = {}) {
  const corepack = path.join(path.dirname(process.execPath), 'node_modules/corepack/dist/corepack.js')
  if (!existsSync(corepack)) throw new Error('COREPACK_RUNTIME_MISSING')
  return run(process.execPath, [corepack, 'pnpm', ...args], options)
}

export async function packageRelease({ dryRun = false, output = path.join(root, 'dist'), epoch: suppliedEpoch } = {}) {
  const status = run('git', ['status', '--porcelain', '--untracked-files=all'])
  if (status && !dryRun) throw new Error('RELEASE_DIRTY_TREE: commit changes before a formal build, or use --dry-run for a development candidate')
  const commit = run('git', ['rev-parse', 'HEAD'])
  const epoch = Number(suppliedEpoch ?? process.env.SOURCE_DATE_EPOCH ?? run('git', ['show', '-s', '--format=%ct', 'HEAD']))
  if (!Number.isSafeInteger(epoch) || epoch < 315532800 || epoch > 4294967295) throw new Error('SOURCE_DATE_EPOCH_INVALID')
  output = path.resolve(output)
  const relative = path.relative(root, output)
  if (relative.startsWith('..') || path.isAbsolute(relative) || !relative || !['dist', 'try'].includes(relative.split(path.sep)[0])) throw new Error('RELEASE_OUTPUT_OUTSIDE_ARTIFACT_ROOT')
  mkdirSync(output, { recursive: true })
  const scratchRoot = path.join(root, 'dist/.release-work')
  mkdirSync(scratchRoot, { recursive: true })
  const scratch = mkdtempSync(path.join(scratchRoot, 'build-'))
  const stage = path.join(scratch, 'package')
  mkdirSync(stage)
  const env = { ...process.env, SOURCE_DATE_EPOCH: String(epoch), PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', TMP: scratch, TEMP: scratch, TMPDIR: scratch }
  try {
    console.log('RELEASE: building TypeScript runtime')
    manager(['build'], { env })
    const graph = dependencyGraph()
    console.log(`RELEASE: reading locked supply chain (${graph.nodes.size} npm distributions)`)
    const supply = buildSbom({ epoch, graph })
    const base = json(path.join(root, 'packages/profile-data-analysis/package.json'))
    const version = base.version
    copyTree(path.join(root, 'packages/profile-data-analysis/dist'), path.join(stage, 'dist'), { firstParty: true })
    cpSync(path.join(root, 'packages/profile-data-analysis/cordis.patch.yml'), path.join(stage, 'cordis.patch.yml'))
    cpSync(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'))
    cpSync(path.join(root, 'NOTICE'), path.join(stage, 'NOTICE'))
    copyTree(path.join(root, 'skills/core'), path.join(stage, 'skills/core'))
    rmSync(path.join(stage, 'skills/core/README.md'), { force: true })
    const provenance = json(path.join(stage, 'skills/core/provenance.json'))
    for (const skill of provenance.skills) {
      const file = `skills/core/${skill.name}/SKILL.md`
      if (skill.sourceUrl) skill.sourceUrl = `bundled:${file}`
      skill.bundledSha256 = sha256(readFileSync(path.join(stage, file)))
    }
    writeJson(path.join(stage, 'skills/core/provenance.json'), provenance)
    copyTree(path.join(root, 'python/da_worker'), path.join(stage, 'python/da_worker'))

    // Every internal package is bundled as an actual npm package. No workspace: or
    // file: dependency is left pointing at the source checkout.
    const dependencies = {}
    for (const directory of readdirSync(path.join(root, 'packages')).sort()) {
      if (directory === 'profile-data-analysis') continue
      const source = path.join(root, 'packages', directory), metadata = json(path.join(source, 'package.json'))
      const target = path.join(stage, 'node_modules', metadata.name)
      copyTree(path.join(source, 'dist'), path.join(target, 'dist'), { firstParty: true })
      const internal = { name: metadata.name, version: metadata.version, type: 'module', exports: metadata.exports, license: metadata.license, dependencies: {} }
      for (const [name, range] of Object.entries(metadata.dependencies ?? {})) internal.dependencies[name] = range.startsWith('workspace:') ? version : graph.nodes.get(graph.roots[name])?.metadata.version ?? range
      writeJson(path.join(target, 'package.json'), internal)
      cpSync(path.join(root, 'LICENSE'), path.join(target, 'LICENSE'))
      cpSync(path.join(root, 'NOTICE'), path.join(target, 'NOTICE'))
      dependencies[metadata.name] = metadata.version
    }
    const hoisted = new Map(Object.entries(graph.roots))
    for (const [key, node] of graph.nodes) if (!hoisted.has(node.metadata.name)) hoisted.set(node.metadata.name, key)
    const installed = new Set()
    const install = (key, target, ancestors) => {
      if (installed.has(target)) return
      installed.add(target)
      const node = graph.nodes.get(key)
      copyTree(node.directory, target, { thirdParty: true })
      for (const [name, child] of Object.entries(node.dependencies)) {
        if (hoisted.get(name) === child || ancestors.get(name) === child) continue
        install(child, path.join(target, 'node_modules', name), new Map([...ancestors, [node.metadata.name, key]]))
      }
    }
    for (const [name, key] of [...hoisted].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
      install(key, path.join(stage, 'node_modules', name), new Map())
      dependencies[name] = graph.nodes.get(key).metadata.version
    }
    const manifest = { name: base.name, version, description: 'Academic and Business Data Analysis Agent for DeepSeek Harness', type: 'module', main: base.main, types: base.types, exports: base.exports, license: base.license, engines: json(path.join(root, 'package.json')).engines, dsh: base.dsh, dependencies, bundledDependencies: Object.keys(dependencies).sort(), files: ['dist', 'cordis.patch.yml', 'skills', 'python', 'bundle-manifest.json', 'LICENSE', 'NOTICE'] }
    writeJson(path.join(stage, 'package.json'), manifest)
    writeJson(path.join(stage, 'bundle-manifest.json'), { schemaVersion: 1, name: base.name, version, skills: provenance.skills.map(item => item.name).sort(), packages: ['@data-analysis-agent/profile', ...Object.keys(dependencies).filter(name => name.startsWith('@data-analysis-agent/'))].sort(), projectRoot: '.', pythonModuleRoot: 'python', provenance: 'skills/core/provenance.json' })
    console.log(`RELEASE: packing runtime (${installed.size} installed package locations)`)
    manager(['--config.node-linker=hoisted', 'pack', '--pack-destination', scratch], { cwd: stage, env })
    const packed = readdirSync(scratch).find(name => name.endsWith('.tgz'))
    if (!packed) throw new Error('NPM_PACK_MISSING')
    const tgz = `data-analysis-profile-${version}.tgz`
    run(python(), [path.join(root, 'release/archive.py'), 'normalize-tar', path.join(scratch, packed), path.join(output, tgz), String(epoch)], { env })

    const pythonSource = path.join(scratch, 'worker')
    mkdirSync(pythonSource)
    copyTree(path.join(root, 'python/da_worker'), path.join(pythonSource, 'da_worker'))
    cpSync(path.join(root, 'python/pyproject.toml'), path.join(pythonSource, 'pyproject.toml'))
    cpSync(path.join(root, 'LICENSE'), path.join(pythonSource, 'LICENSE'))
    cpSync(path.join(root, 'NOTICE'), path.join(pythonSource, 'NOTICE'))
    const wheelOutput = path.join(scratch, 'wheels')
    run(python(), ['-m', 'build', '--wheel', '--no-isolation', '--outdir', wheelOutput, pythonSource], { env })
    const wheel = readdirSync(wheelOutput).find(name => name.endsWith('.whl'))
    if (!wheel) throw new Error('WORKER_WHEEL_MISSING')
    cpSync(path.join(wheelOutput, wheel), path.join(output, wheel))
    const templateRoot = path.join(scratch, 'template')
    mkdirSync(templateRoot)
    const template = JSON.parse(readFileSync(path.join(root, 'release/profile/package.template.json'), 'utf8').replaceAll('__VERSION__', version))
    writeJson(path.join(templateRoot, 'package.json'), template)
    const web = structuredClone(template)
    web.dsh.profile.bundles[1] = '@deepseek-ai/dsh-web-app'
    writeJson(path.join(templateRoot, 'package.web.json'), web)
    writeFileSync(path.join(templateRoot, 'cordis.patch.yml'), '[]\n')
    cpSync(path.join(root, 'release/README.md'), path.join(templateRoot, 'README.md'))
    const zip = 'data-analysis-profile-template.zip'
    run(python(), [path.join(root, 'release/archive.py'), 'zip', templateRoot, path.join(output, zip), String(epoch)], { env })
    writeJson(path.join(output, 'sbom.cdx.json'), supply.sbom)
    writeFileSync(path.join(output, 'THIRD_PARTY_NOTICES.md'), supply.notices)
    writeFileSync(path.join(output, 'requirements.lock.txt'), supply.requirements)
    const names = [tgz, wheel, zip, 'sbom.cdx.json', 'THIRD_PARTY_NOTICES.md', 'requirements.lock.txt'].sort()
    const files = names.map(file => { const data = readFileSync(path.join(output, file)); return { path: file, sha256: sha256(data), bytes: data.length } })
    writeFileSync(path.join(output, 'checksums.sha256'), files.map(item => `${item.sha256}  ${item.path}`).join('\n') + '\n')
    const buildManifest = { schemaVersion: 1, version, commit, sourceDateEpoch: epoch, mode: dryRun ? 'development-candidate' : 'clean-build', sourceDirty: Boolean(status), platform: process.platform, arch: process.arch, runtime: { node: process.versions.node, python: supply.pythonVersion, pnpm: manager(['--version']) }, locks: { npm: sha256(readFileSync(path.join(root, 'pnpm-lock.yaml'))), python: sha256(readFileSync(path.join(root, 'python/pylock.toml'))) }, harnessVersions: Object.fromEntries([...graph.nodes.values()].filter(node => node.metadata.name.startsWith('@deepseek-ai/dsh')).map(node => [node.metadata.name, node.metadata.version]).sort(([a], [b]) => a.localeCompare(b, 'en'))), artifacts: files }
    writeJson(path.join(output, 'build-manifest.json'), buildManifest)
    await verifyPackage(path.join(output, 'build-manifest.json'))
    return buildManifest
  } finally {
    const resolved = path.resolve(scratch)
    if (!resolved.startsWith(path.resolve(scratchRoot) + path.sep)) throw new Error('RELEASE_CLEANUP_BOUNDARY')
    rmSync(resolved, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter(value => value !== '--')
  const allowed = new Set(['--dry-run', '--output'])
  for (let i = 0; i < args.length; i++) { if (!allowed.has(args[i])) throw new Error('RELEASE_ARGUMENT_INVALID'); if (args[i] === '--output') i++ }
  const outputIndex = args.indexOf('--output')
  const result = await packageRelease({ dryRun: args.includes('--dry-run'), ...(outputIndex >= 0 ? { output: args[outputIndex + 1] } : {}) })
  console.log(JSON.stringify({ status: 'PACKAGE_VERIFIED', mode: result.mode, artifacts: result.artifacts.length }))
}
