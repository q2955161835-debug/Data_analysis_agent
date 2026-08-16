import { readFile, writeFile } from 'node:fs/promises'


const valueAfter = name => process.argv[process.argv.indexOf(name) + 1]
const requestPath = valueAfter('--request')
const responsePath = valueAfter('--response')
const request = JSON.parse(await readFile(requestPath, 'utf8'))

if (request.operation === 'test.nonzero') process.exit(7)
if (request.operation === 'test.stdout-large') process.stdout.write('x'.repeat(8192))
if (request.operation === 'test.sleep') await new Promise(resolve => setTimeout(resolve, 3000))
if (request.operation === 'test.invalid-response') {
  await writeFile(responsePath, '{}', 'utf8')
  process.exit(0)
}

const warnings = request.operation === 'test.environment'
  ? [{
      code: 'ENVIRONMENT_PROBE',
      message: process.env.DEEPSEEK_API_KEY === undefined ? 'isolated' : 'leaked',
      retryable: false,
    }]
  : []

await writeFile(responsePath, JSON.stringify({
  schemaVersion: '1.0',
  status: 'ok',
  artifacts: [],
  warnings,
  metrics: { elapsedMs: 1 },
}), 'utf8')
