import { check, field, list } from './data.js'

function builtin(id, name, steps) {
  return { id, name, revision: 1, builtin: true,
    steps: steps.map(([name, instructions]) => ({ name, instructions })) }
}

export const presets = [
  builtin('development', '研发交付', [
    ['开发', '按验收标准完成修改，记录变更范围和验证结果。'],
    ['Review', '检查实现和测试，指出具体风险以及需要修正的地方。'],
    ['QA', '复核验收标准和回归场景，列出通过项、失败项和未验证项。'],
  ]),
  builtin('content', '内容生产', [
    ['策划', '明确受众和主题，列出提纲与需要核实的信息。'],
    ['撰写', '依据提纲完成初稿，标明事实来源。'],
    ['校对', '核查事实和表述，交付修订稿及仍待确认的问题。'],
  ]),
  builtin('community', '社区维护', [
    ['整理反馈', '按主题归纳反馈，标记影响范围和紧急程度。'],
    ['拟定回复', '针对反馈拟定回复，说明可行的处理办法。'],
    ['复核', '检查隐私和措辞，整理供人工确认的回复稿。'],
  ]),
  { id: 'git-delivery', name: 'Git 研发交付', revision: 1, builtin: true, maxReworks: 2, steps: [
    { name: '开发', mode: 'write', onFailure: null, instructions: '按验收标准在当前检出上修改代码和测试。返工时依据最近的审查或测试结果修复。' },
    { name: 'Review', mode: 'read', onFailure: 0, instructions: '只读审查当前提交的实现与测试。未通过时首行写 DUBHIVE_REWORK 并列出修复要求。' },
    { name: 'QA', mode: 'test', onFailure: 0, instructions: '结合本机实际测试结果核对验收标准。不修改文件，说明通过项、失败项和仍需人工核对的内容。' },
  ] },
]

const documentKeys = ['operationId', 'id', 'revision', 'name', 'steps', 'maxReworks']
const stepKeys = ['name', 'instructions', 'mode', 'onFailure', 'reviewRequired', 'boardStage', 'humanStep']
const resourceId = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i

export function fields(data, allowed) {
  check(data && typeof data === 'object' && !Array.isArray(data) &&
    Object.keys(data).every(key => allowed.includes(key)), '工作流字段无效，请检查是否包含多余的绑定信息。')
}

function nameOf(value) {
  const name = field(value, '名称', 40).normalize('NFC')
  check(!/\p{Cc}/u.test(name), '名称请勿使用控制字符。')
  return name
}

function humanStep(value, publish) {
  fields(value, publish ? ['name','instructions'] : ['name','instructions','memberId'])
  const result = { name:nameOf(value.name), instructions:field(value.instructions, '人工处理要求', 2000) }
  if (!publish) result.memberId = field(value.memberId, '人工处理人', 64)
  return result
}

// Parse only declared fields. Portable templates carry no actor, device or project bindings.
export function workflowDefinition(data, publish) {
  fields(data, publish ? documentKeys : [...documentKeys, 'disabled'])
  check(data.disabled === undefined || data.disabled === false, '停用设置无效。')
  if (publish) check(!presets.some(t => t.id === data.id), '内置模板不可修改。', 409)
  const name = nameOf(data.name)
  const steps = list(data.steps, '步骤', 8).map(item => {
    fields(item, publish ? stepKeys : [...stepKeys, 'botId', 'botRevision'])
    const step = { name: nameOf(item.name), instructions: field(item.instructions, '步骤说明', 2000, true) }
    if (item.boardStage !== undefined) step.boardStage = nameOf(item.boardStage)
    if (item.humanStep !== undefined) {
      check(item.reviewRequired === true,'人工处理步骤须等待处理结果。')
      step.humanStep = humanStep(item.humanStep, publish)
    }
    if (item.mode !== undefined) {
      check(['text', 'write', 'read', 'test'].includes(item.mode), '步骤模式无效。')
      step.mode = item.mode
    }
    if (item.onFailure !== undefined) step.onFailure = item.onFailure
    if (item.reviewRequired !== undefined) {
      check(typeof item.reviewRequired === 'boolean', '请指定交接前是否需要人工审查。')
      if (item.reviewRequired) step.reviewRequired = true
    }
    return publish ? step : { ...step, botId: item.botId, botRevision: item.botRevision }
  })
  check(steps.length, '至少需要一个步骤。')
  check(!steps.at(-1).reviewRequired, '末步交付直接进入人工验收，无需额外审查。')
  const entry = { name, steps }
  const git = steps[0].mode === 'write'
  steps.forEach(({ mode = 'text', onFailure }, i) => {
    check(git === (mode !== 'text'), 'Git 流程须从开发写入开始，不能混用文本步骤。')
    if (onFailure == null) return
    check(Number.isInteger(onFailure) && onFailure >= 0 && onFailure < i &&
      (!git || steps[onFailure].mode === 'write'), '返工须指向更早的步骤，Git 流程仅可退回开发写入步骤。')
  })
  if (data.maxReworks !== undefined) {
    check(Number.isInteger(data.maxReworks) && data.maxReworks >= 1 && data.maxReworks <= 5, '自动返工上限为 1 至 5 次。')
    entry.maxReworks = data.maxReworks
  }
  if (publish) {
    check(!resourceId.test(JSON.stringify({ name, steps })), '公开模板不能包含项目资源编号。')
    entry.builtin = false
  } else entry.disabled = false
  return entry
}
