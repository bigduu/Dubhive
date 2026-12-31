import { check, current, field } from './data.js'

function fields(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k)), 'Git 信息缺失或包含未支持的字段。')
}

function commit(value) {
  check(typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) && value !== '0'.repeat(40), '需要完整的 Git 提交编号。')
  return value
}

// No remote URL, argv, filesystem paths or agent-provided commands cross this boundary.
export function registration(git) {
  if (git === undefined) return {}
  fields(git, ['repository', 'base', 'check', 'transport'])
  const repository = field(git.repository, '仓库标识', 100)
  check(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(repository), '仓库标识无效。')
  const name = git.check == null ? null : field(git.check, '测试名称')
  check(!name || !/\p{Cc}/u.test(name), '测试名称无效。')
  const { transport } = git
  check(transport === undefined || transport === 'local' || transport === 'ssh', '不支持这种 Git 传输方式。')
  return { git: { repository, base: commit(git.base), check: name, ...(transport && { transport }) } }
}

export function compatible(device, step, repo) {
  const { git } = device
  check(!!git === ((step.mode ?? 'text') !== 'text'), 'Git 设备仅可用于 Git 工作流，文本步骤请使用普通设备。', 409)
  if (repo) check(git.repository === repo.repository && git.base === repo.base, '步骤必须使用同一仓库和基准提交。', 409)
  if (step.mode === 'test') check(git.check, 'QA 设备还没有登记本机测试命令。', 409)
  return git
}

export function checkoutPlan(device, workflow, previous) {
  const { repository, base } = device.git
  const input = previous?.git.head ?? base
  const sourceId = previous?.git.mode === 'write' ? previous.id : previous?.git.sourceId ?? null
  return { repository, base, runId: workflow.runId, mode: workflow.steps[workflow.index].mode, input, sourceId }
}

export function evidence(device, assignment, git) {
  const plan = assignment.git
  if (!plan) {
    check(git === undefined, '文本任务不能回传 Git 结果。')
    return
  }
  const testing = plan.mode === 'test'
  fields(git, testing ? ['head', 'ref', 'check'] : ['head', 'ref'])
  const head = commit(git.head)
  const ref = plan.mode === 'write' ? 'refs/heads/dubhive/' + plan.runId + '/' + assignment.id : null
  current(git.ref, ref)
  if (!ref) current(head, plan.input)
  const result = { ...plan, head, ref }
  if (testing) {
    fields(git.check, ['name', 'exitCode', 'durationMs', 'output'])
    const { name, exitCode, durationMs, output } = git.check
    current(name, device.git.check)
    check(Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255 &&
      Number.isSafeInteger(durationMs) && durationMs >= 0 && typeof output === 'string' &&
      output.length <= 8192 && output.isWellFormed() && !output.includes('\0'), '测试回执格式无效。')
    result.check = { name, exitCode, durationMs, output }
  }
  // Replayed completion must match the whole receipt, not just its prose.
  if (assignment.summary) current(JSON.stringify(result), JSON.stringify(plan))
  return result
}
