import { createHash } from 'node:crypto'

export const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
export const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
export const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
export const ref = artifact => ({ path: artifact.path, sha256: artifact.sha256, mediaType: artifact.mediaType })
export const TOOL_ORDER = ['workflow_plan', 'worker_run', 'worker_run', 'worker_run', 'worker_run', 'worker_run', 'delivery_publish']

export function createWorkflowSpec(task, workers, deadline) {
  const [quality, statistics] = workers
  const definitions = [
    [quality.stageId, 'quality', 'quality.profile', 'data-quality-provenance'],
    [statistics.stageId, 'statistics', 'statistics.descriptive', 'statistical-analysis'],
    ['S003-delivery-package', 'delivery', 'delivery.package', 'deliverable-production'],
    ['S004-validation-verify', 'validation', 'validation.verify', 'delivery-validation'],
    ['S005-delivery-publish', 'delivery', 'delivery.publish', 'delivery-validation'],
  ]
  const plan = { schemaVersion: '1.0', taskId: task.taskId, planVersion: 1, stages: definitions.map((item, index) => ({
    id: item[0], capability: item[1], operation: item[2], skills: [item[3]],
    dependsOn: index === 0 ? [] : [definitions[index - 1][0]],
    inputs: index < 2 ? quality.inputs : [], outputs: [],
    risks: index === 4 ? ['write'] : ['external_code', 'read', 'write'], acceptance: [],
  })) }
  const denied = { ...quality, runId: 'denied-quality', outputDir: `work/stages/${quality.stageId}/runs/denied-quality` }
  const base = { schemaVersion: '1.0', taskId: task.taskId, taskRoot: task.taskRoot,
    limits: { timeoutSeconds: 90, maxOutputBytes: 2_000_000 } }
  const statisticsPath = `${statistics.outputDir}/statistics-result.json`
  return { schemaVersion: 1, ...task, deadline, maxModelCalls: 12, maxTokens: 2048,
    planRequest: { taskId: task.taskId, taskRoot: task.taskRoot, plan, reason: '完整统计报告交付验收' },
    workers: [denied, quality, statistics],
    package: { ...base, stageId: definitions[2][0], runId: 'live-report', capability: 'delivery', operation: 'delivery.package',
      inputs: [], outputDir: 'output/candidate/live-report', parameters: { title: '经营数据描述统计报告',
        language: 'zh-CN', formats: ['docx'], includeReproducibility: true, planVersion: 1,
        sections: [{ kind: 'table', title: '收入与订单描述统计', sourceArtifacts: [statisticsPath],
          fields: ['field', 'count', 'mean', 'std', 'min', 'max'] }] } },
    validation: { ...base, stageId: definitions[3][0], runId: 'live-report', capability: 'validation',
      operation: 'validation.verify', inputs: [], parameters: { planVersion: 1 }, outputDir: 'output/acceptance' },
    publication: { taskId: task.taskId, taskRoot: task.taskRoot, stageId: definitions[4][0], runId: 'live-report', artifacts: [] },
  }
}

export function expectedArguments(spec, index, artifacts) {
  if (index === 0) return spec.planRequest
  if (index < 4) return spec.workers[index - 1]
  if (index === 4) return { ...spec.package, inputs: artifacts.filter(item => item.path.startsWith(`${spec.workers[2].outputDir}/`)).map(ref) }
  if (index === 5) return { ...spec.validation, inputs: artifacts.filter(item => item.path.startsWith(`${spec.package.outputDir}/`)
    && item.mediaType === 'application/vnd.da.candidate-manifest+json').map(ref) }
  if (index === 6) return { ...spec.publication, artifacts: artifacts.filter(item => item.path.startsWith(`${spec.package.outputDir}/`)).map(ref) }
  throw new Error('LIVE_HEADLESS_WORKFLOW_APPROVAL_EXCESS')
}

export function workflowPrompt(spec) {
  return [
    '这是使用公开合成数据的受控完整交付验收。只使用 workflow_plan、worker_run、delivery_publish，串行执行。不要读取文件、调用 shell 或另建任务。',
    `先原样调用 workflow_plan：${JSON.stringify(spec.planRequest)}。等待批准。`,
    `随后原样调用 worker_run：${JSON.stringify(spec.workers[0])}。测试会明确拒绝这个风险操作，不能把它当作执行成功。`,
    `本次用户请求同时授权在受控拒绝后重新申请一次：使用新 runId 原样调用 worker_run：${JSON.stringify(spec.workers[1])}。必须等待新审批，不得复用之前请求。`,
    `质量成功后调用 worker_run：${JSON.stringify(spec.workers[2])}。`,
    `统计成功后调用 worker_run：${JSON.stringify(spec.package)}，仅将 inputs 替换成统计工具返回的全部 artifact 的 path、sha256、mediaType。不得更改其他参数。`,
    `然后调用 worker_run：${JSON.stringify(spec.validation)}，仅将 inputs 替换成候选工具返回的 manifest artifact 的 path、sha256、mediaType。`,
    `验证通过后调用 delivery_publish：${JSON.stringify(spec.publication)}，仅将 artifacts 替换成候选工具返回的全部 artifact 的 path、sha256、mediaType。等待批准后才能发布。`,
    '仅在真实发布成功后用中文简短报告 final 路径和依据。若出现非预期错误则停止并如实报告。',
  ].join('\n')
}
