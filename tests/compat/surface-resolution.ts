import { createRequire } from 'node:module'
import path from 'node:path'


const SURFACES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-headless',
]


export function assertTargetSurfaceResolution(): void {
  const root = path.resolve(process.env.DA_HARNESS_COMPAT_ROOT ?? process.cwd())
  const require = createRequire(path.join(root, 'package.json'))
  for (const packageName of SURFACES) {
    if (require.resolve(packageName).length === 0) throw new Error('COMPAT_SURFACE_RESOLUTION_FAILED')
  }
}
