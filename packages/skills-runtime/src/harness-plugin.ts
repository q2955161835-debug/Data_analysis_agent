import type { HarnessBridge } from '@data-analysis-agent/harness-adapter'

import {
  createSkillsRuntime,
  type SkillsRuntime,
  type SkillsRuntimeOptions,
} from './loader.js'


export interface InstalledSkillsRuntimePlugin {
  runtime: SkillsRuntime
  flush(): Promise<void>
  dispose(): void
}


export function installSkillsRuntimePlugin(
  bridge: HarnessBridge,
  options: SkillsRuntimeOptions,
): InstalledSkillsRuntimePlugin {
  const runtime = createSkillsRuntime(bridge, options)
  let pending = Promise.resolve()
  const disposeObserver = bridge.observeToolResult((call, result) => {
    pending = pending.then(() => runtime.recordToolResult(call, result))
  })
  return {
    runtime,
    async flush() {
      await pending
      await runtime.flush()
    },
    dispose: disposeObserver,
  }
}
