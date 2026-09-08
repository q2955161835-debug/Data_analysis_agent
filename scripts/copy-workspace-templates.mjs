import { cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageRoot = path.join(projectRoot, 'packages', 'workspace')
const target = path.resolve(packageRoot, 'dist', 'templates')
if (path.relative(packageRoot, target) !== path.join('dist', 'templates')) throw new Error('WORKSPACE_TEMPLATE_BUILD_PATH_INVALID')
// Own generated assets only: replacing this directory also removes templates
// deleted from the source, without leaving obsolete files in the next package.
await mkdir(path.dirname(target), { recursive: true })
await rm(target, { recursive: true, force: true })
await cp(path.join(projectRoot, 'templates', 'workspace'), target, { recursive: true, force: false })
