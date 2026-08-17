import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'


const repoRoot = process.cwd()
const textExtensions = new Set(['.json', '.jsonl', '.log', '.md', '.txt', '.yaml', '.yml'])
const skippedDirectories = new Set([
  '.git',
  '.venv',
  'artifacts',
  'dist',
  'node_modules',
  'runtime',
  'source',
])
const logSkippedDirectories = new Set(['.git', '.venv', 'dist', 'node_modules'])


function relative(file) {
  let result = path.relative(repoRoot, file).split(path.sep).join('/')
  for (const secret of exactSecrets) result = result.replaceAll(secret, '[redacted]')
  result = result.replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/gu, '[redacted]')
  result = result.replace(/Bearer\s+[A-Za-z0-9._~-]{20,}/giu, 'Bearer [redacted]')
  return result
}


function collectTrackedFiles() {
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'buffer',
    shell: false,
    windowsHide: true,
  })
  if (result.status !== 0) {
    process.stderr.write('SECRET_SCAN_FAILED git-index\n')
    process.exit(2)
  }
  return result.stdout.toString('utf8').split('\0').filter(Boolean).map(file => path.resolve(repoRoot, file))
}


function walk(root, accept, files, skipped = skippedDirectories) {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name)) walk(target, accept, files, skipped)
      continue
    }
    if (entry.isFile() && accept(target)) files.add(target)
  }
}


const files = new Set(collectTrackedFiles())
for (const extraRoot of ['try', 'test-results']) {
  walk(path.resolve(repoRoot, extraRoot), file => textExtensions.has(path.extname(file).toLowerCase()), files)
}
walk(repoRoot, file => path.extname(file).toLowerCase() === '.log', files, logSkippedDirectories)


const exactSecrets = [process.env.SECRET_SCAN_SENTINEL, process.env.DEEPSEEK_API_KEY]
  .map(value => value?.trim())
  .filter(value => value !== undefined && value.length >= 8)
const patternRules = [
  { name: 'deepseek-key-assignment', pattern: /DEEPSEEK_API_KEY\s*[:=]\s*["']?(?!(?:deepseek-)?(?:example|placeholder|sentinel|test)\b|[$<])[^\s"'`,;#]{8,}/iu },
  { name: 'bearer-token', pattern: /Authorization\s*[:=]\s*["']?Bearer\s+[A-Za-z0-9._~-]{20,}/iu },
  { name: 'provider-key-prefix', pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/u },
]
const findings = []
const genericAssignment = /(?:^|[^A-Za-z0-9])(?:[A-Z][A-Z0-9]*_)?(?:PASSWORD|TOKEN|SECRET)\s*[:=]\s*["']?([^\s"'`,;#]{8,})/gu
const genericPlaceholderParts = ['example', 'placeholder', 'sentinel', 'test', 'change', 'fixture', 'mock', 'fake', 'dummy', 'sample']


function hasGenericSecretAssignment(text) {
  for (const match of text.matchAll(genericAssignment)) {
    const candidate = match[1].toLowerCase()
    if (!candidate.startsWith('$') && !candidate.startsWith('<')
      && !genericPlaceholderParts.some(part => candidate.includes(part))) return true
  }
  return false
}


for (const file of [...files].sort()) {
  let buffer
  try {
    buffer = readFileSync(file)
  } catch {
    findings.push({ file, rule: 'unreadable-file' })
    continue
  }
  if (buffer.subarray(0, 8192).includes(0)) continue
  const text = buffer.toString('utf8')
  if (exactSecrets.some(secret => text.includes(secret))) {
    findings.push({ file, rule: 'exact-secret' })
    continue
  }
  const matched = patternRules.find(rule => rule.pattern.test(text))
  if (matched !== undefined) findings.push({ file, rule: matched.name })
  else if (hasGenericSecretAssignment(text)) findings.push({ file, rule: 'generic-secret-assignment' })
}


for (const finding of findings) {
  process.stderr.write(`SECRET_LEAK_DETECTED ${finding.rule} ${relative(finding.file)}\n`)
}
if (findings.length > 0) process.exit(1)
process.stdout.write(`SECRET_SCAN_OK files=${files.size}\n`)
