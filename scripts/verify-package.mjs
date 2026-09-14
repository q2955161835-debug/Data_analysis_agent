import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { json, python, root, run, sha256 } from './build-sbom.mjs'

export const EXPECTED_SKILLS = ['task-workspace', 'requirement-plan', 'adaptive-analysis-workflow', 'data-analysis-customer-service', 'reference-paper-distillation', 'data-quality-provenance', 'workspace-scraping', 'web-scraping', 'statistical-analysis', 'econometrics-analysis', 'enterprise-analysis', 'deliverable-production', 'delivery-validation'].sort()
export function verifyFontEntries(entries, kind) {
  const prefix = kind === 'tgz' ? 'package/python/da_worker/assets/fonts' : 'da_worker/assets/fonts'
  const bytes = name => {
    const entry = entries.find(item => item.path === `${prefix}/${name}`)
    if (!entry?.content) throw new Error('PACKAGE_FONT_INVALID')
    return Buffer.from(entry.content, 'base64')
  }
  const font = bytes('DA-Sans-SC-Regular.ttf'), license = bytes('OFL.txt').toString('utf8')
  let provenance
  try { provenance = JSON.parse(bytes('provenance.json').toString('utf8')) }
  catch { throw new Error('PACKAGE_FONT_INVALID') }
  if (provenance.file !== 'DA-Sans-SC-Regular.ttf' || provenance.license !== 'OFL-1.1'
    || sha256(font) !== provenance.sha256 || font.length !== provenance.bytes
    || !license.includes('SIL OPEN FONT LICENSE Version 1.1')) throw new Error('PACKAGE_FONT_INVALID')
  return provenance
}
export function verifyEntries(entries, kind) {
  const seen = new Set()
  for (const entry of entries) {
    const name = entry.path
    if (seen.has(name) || name.startsWith('/') || name.includes('\\') || name.includes(':') || name.split('/').some(part => part === '..' || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('PACKAGE_UNSAFE_PATH')
    seen.add(name)
    const isTemplate = /node_modules\/@data-analysis-agent\/workspace\/dist\/templates\//.test(name)
    const thirdParty = name.includes('/node_modules/') && !name.includes('/@data-analysis-agent/')
    if (/(^|\/)(\.env(?:\.[^/]*)?|\.git|\.dsh|__pycache__|\.agents|test-results)(\/|$)/.test(name)
      || (!isTemplate && /(^|\/)(AGENTS\.md|tests?)(\/|$)/.test(name))
      || (!isTemplate && !thirdParty && /(^|\/)(try|input|output|验收|进展记录)(\/|$)/.test(name))) throw new Error('PACKAGE_FORBIDDEN_FILE')
    if (thirdParty || !entry.content) continue
    const data = Buffer.from(entry.content, 'base64')
    if (/\.(json|js|ts|py|md|ya?ml|toml|txt)$/.test(name) || /\/(METADATA|RECORD)$/.test(name)) {
      const text = data.toString('utf8')
      if (/(?:file:\/\/\/|[A-Za-z]:[\\/](?:Users|1Folder|0文件夹|29551)|\/(?:home|Users)\/[^\s"']+)/.test(text)) throw new Error('PACKAGE_ABSOLUTE_PATH')
      if (/\bsk-[a-zA-Z0-9_-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)) throw new Error('PACKAGE_SECRET')
      if (name.endsWith('/package.json') && /"(?:workspace:|file:)[^"]*"/.test(text)) throw new Error('PACKAGE_UNRESOLVED_DEPENDENCY')
    }
  }
  const get = name => { const entry = entries.find(item => item.path === name); return entry?.content ? JSON.parse(Buffer.from(entry.content, 'base64').toString()) : undefined }
  if (kind === 'tgz') {
    const manifest = get('package/bundle-manifest.json')
    if (!manifest || manifest.schemaVersion !== 1) throw new Error('PACKAGE_BUNDLE_MANIFEST_MISSING')
    if (JSON.stringify([...manifest.skills].sort()) !== JSON.stringify(EXPECTED_SKILLS)) throw new Error('PACKAGE_SKILL_MISSING')
    for (const name of EXPECTED_SKILLS) if (!seen.has(`package/skills/core/${name}/SKILL.md`)) throw new Error('PACKAGE_SKILL_MISSING')
    const packages = ['contracts', 'harness-adapter', 'policies', 'skills-runtime', 'tools', 'workflow-core', 'workspace']
    for (const name of packages) if (!seen.has(`package/node_modules/@data-analysis-agent/${name}/dist/index.js`)) throw new Error('PACKAGE_RUNTIME_MISSING')
    if (!seen.has('package/cordis.patch.yml') || !seen.has('package/python/da_worker/cli.py')) throw new Error('PACKAGE_RUNTIME_MISSING')
    const metadata = get('package/package.json')
    if (!metadata?.dsh?.bundle?.patch || !metadata.bundledDependencies?.length) throw new Error('PACKAGE_BUNDLE_MANIFEST_MISSING')
  }
  if (kind === 'wheel' && (!entries.some(entry => /\.dist-info\/METADATA$/.test(entry.path)) || !seen.has('da_worker/cli.py'))) throw new Error('PACKAGE_WHEEL_INVALID')
  if (kind === 'tgz' || kind === 'wheel') verifyFontEntries(entries, kind)
  return true
}

const SBOM_HASH_HEX_LENGTHS = new Map([
  ['MD5', 32], ['SHA-1', 40], ['SHA-256', 64], ['SHA-384', 96], ['SHA-512', 128],
  ['SHA3-256', 64], ['SHA3-384', 96], ['SHA3-512', 128],
  ['BLAKE2b-256', 64], ['BLAKE2b-384', 96], ['BLAKE2b-512', 128], ['BLAKE3', 64],
])
const nonblankString = value => typeof value === 'string' && value.trim().length > 0

export function verifySbom(sbom) {
  if (sbom?.bomFormat !== 'CycloneDX' || !Array.isArray(sbom.components) || !sbom.components.length) throw new Error('PACKAGE_SBOM_INVALID')
  const seen = new Set()
  for (const component of sbom.components) {
    if (!component || !nonblankString(component.name) || !nonblankString(component.version) || !nonblankString(component.purl) || seen.has(component.purl) || !Array.isArray(component.hashes) || !component.hashes.length) throw new Error('PACKAGE_SBOM_INVALID')
    seen.add(component.purl)
    for (const hash of component.hashes) {
      const length = hash && SBOM_HASH_HEX_LENGTHS.get(hash.alg)
      if (!length || typeof hash.content !== 'string' || hash.content.length !== length || !/^[a-fA-F0-9]+$/.test(hash.content)) throw new Error('PACKAGE_SBOM_INVALID')
    }
    if (!Array.isArray(component.licenses) || !component.licenses.length) throw new Error('LICENSE_UNKNOWN')
    for (const value of component.licenses) {
      const license = value?.license
      // CycloneDX license metadata identifies a license by name OR SPDX id.
      // A truthy object, blank text or padded unknown marker is not evidence.
      const fields = [license?.name, license?.id].filter(field => field !== undefined)
      if (fields.length !== 1 || !nonblankString(fields[0]) || /^(UNKNOWN|UNLICENSED|NOASSERTION)$/i.test(fields[0].trim())) throw new Error('LICENSE_UNKNOWN')
    }
  }
  return true
}

export function verifyReproducibility(manifest, other) {
  for (const field of ['commit', 'sourceDateEpoch', 'platform', 'arch', 'runtime', 'locks', 'mode', 'sourceDirty', 'artifacts']) {
    if (JSON.stringify(manifest[field]) !== JSON.stringify(other[field])) throw new Error('PACKAGE_NOT_REPRODUCIBLE')
  }
  return true
}

export async function verifyPackage(manifestPath, { compare } = {}) {
  const manifest = json(manifestPath), directory = path.dirname(path.resolve(manifestPath))
  if (manifest.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(manifest.commit ?? '') || !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== 6) throw new Error('PACKAGE_BUILD_MANIFEST_INVALID')
  const artifacts = manifest.artifacts
  for (const suffix of ['.tgz', '.whl', '-template.zip', 'sbom.cdx.json', 'THIRD_PARTY_NOTICES.md', 'requirements.lock.txt']) if (artifacts.filter(item => item.path.endsWith(suffix)).length !== 1) throw new Error('PACKAGE_ARTIFACT_MISSING')
  const scratchRoot = path.join(root, 'dist/.release-work')
  mkdirSync(scratchRoot, { recursive: true })
  const scratch = mkdtempSync(path.join(scratchRoot, 'verify-'))
  const fonts = []
  try {
    for (const file of artifacts) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(file.path) || path.basename(file.path) !== file.path || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('PACKAGE_UNSAFE_PATH')
      const filename = path.join(directory, file.path)
      if (!existsSync(filename)) throw new Error('PACKAGE_ARTIFACT_MISSING')
      const data = readFileSync(filename)
      if (sha256(data) !== file.sha256 || data.length !== file.bytes) throw new Error('PACKAGE_CHECKSUM_MISMATCH')
      if (file.path.endsWith('.tgz') || file.path.endsWith('.whl') || file.path.endsWith('.zip')) {
        const inventory = path.join(scratch, 'inventory.json')
        run(python(), [path.join(root, 'release/archive.py'), 'inspect', filename, inventory])
        const entries = json(inventory), kind = file.path.endsWith('.tgz') ? 'tgz' : file.path.endsWith('.whl') ? 'wheel' : 'template'
        verifyEntries(entries, kind)
        if (kind !== 'template') fonts.push(verifyFontEntries(entries, kind))
      }
    }
    const checksums = artifacts.map(file => `${file.sha256}  ${file.path}`).join('\n') + '\n'
    if (readFileSync(path.join(directory, 'checksums.sha256'), 'utf8') !== checksums) throw new Error('PACKAGE_CHECKSUM_MISMATCH')
    const sbom = json(path.join(directory, 'sbom.cdx.json'))
    verifySbom(sbom)
    const font = sbom.components.find(component => component.purl === `pkg:generic/da-sans-sc@${fonts[0]?.version}`)
    if (!font || fonts.length !== 2 || fonts.some(item => item.sha256 !== fonts[0].sha256 || item.version !== fonts[0].version)
      || !font.hashes.some(hash => hash.alg === 'SHA-256' && hash.content === fonts[0].sha256)
      || !font.licenses.some(value => value.license?.id === 'OFL-1.1')) throw new Error('PACKAGE_FONT_SBOM_MISMATCH')
    if (compare) {
      const other = await verifyPackage(compare)
      verifyReproducibility(manifest, other)
    }
    return manifest
  } finally {
    if (!path.resolve(scratch).startsWith(path.resolve(scratchRoot) + path.sep)) throw new Error('PACKAGE_CLEANUP_BOUNDARY')
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = process.argv[2] ?? path.join(root, 'dist/build-manifest.json')
  const compare = process.argv[3] === '--compare' ? process.argv[4] : undefined
  const result = await verifyPackage(manifest, { compare })
  console.log(JSON.stringify({ status: 'PACKAGE_VERIFIED', mode: result.mode, reproducible: Boolean(compare), artifacts: result.artifacts.length }))
}
