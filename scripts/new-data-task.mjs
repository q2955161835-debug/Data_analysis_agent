import { createTask } from '../packages/workspace/src/index.ts'


function fail(code, detail = '') {
  process.stderr.write(`${code}${detail ? `: ${detail}` : ''}\n`)
  process.exit(2)
}


function parse(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--') continue
    if (!['--workspace', '--date', '--slug', '--title'].includes(token)) fail('UNKNOWN_ARGUMENT', token)
    const value = argv[index + 1]
    if (value === undefined || value === '--' || value.startsWith('--')) fail('ARGUMENT_VALUE_REQUIRED', token)
    values.set(token, value)
    index += 1
  }
  return values
}


const values = parse(process.argv.slice(2))
const workspaceRoot = values.get('--workspace')
if (workspaceRoot === undefined) fail('WORKSPACE_ROOT_REQUIRED', 'pass --workspace explicitly')
for (const required of ['--date', '--slug', '--title']) {
  if (!values.has(required)) fail('ARGUMENT_REQUIRED', required)
}

try {
  const created = await createTask({
    workspaceRoot,
    date: values.get('--date'),
    slug: values.get('--slug'),
    title: values.get('--title'),
  })
  process.stdout.write(`${JSON.stringify(created)}\n`)
} catch (error) {
  fail('TASK_CREATE_FAILED', error instanceof Error ? error.message : String(error))
}
