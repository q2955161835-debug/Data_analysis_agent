import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'


function resolvePython() {
  const configured = process.env.DA_PYTHON?.trim()
  if (configured) return configured
  const projectPython = process.platform === 'win32'
    ? path.resolve('.venv', 'Scripts', 'python.exe')
    : path.resolve('.venv', 'bin', 'python')
  if (existsSync(projectPython)) return projectPython
  return process.platform === 'win32' ? 'python' : 'python3'
}


const pythonPath = path.resolve('python')
const completed = spawnSync(
  resolvePython(),
  ['-m', 'pytest', '-c', 'python/pyproject.toml', 'python/tests', '-q', ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      PYTHONPATH: process.env.PYTHONPATH
        ? `${pythonPath}${path.delimiter}${process.env.PYTHONPATH}`
        : pythonPath,
    },
  },
)

if (completed.error) {
  process.stderr.write(`Unable to start the configured Python interpreter: ${completed.error.message}\n`)
  process.exit(1)
}
process.exit(completed.status ?? 1)
