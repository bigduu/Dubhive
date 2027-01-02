import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, distinct, field, list } from './data.js'
import { compatible } from './git.js'
import { routingPrompt, parse } from './routing-proposal.js'
import { selectHarness } from './harnesses.js'
import { canInvoke, requireInvocation } from './bot-access.js'

const reference = ({ id, name, revision }) => ({ id, name, revision })
const disabled = () => ({ id: 'settings', revision: 0, mode: 'off', botId: null, botRevision: null,
  botName: null, actor: null, instructions: '', targets: [], labelOptions: [], autoPriority: false })

function fields(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key)), '分流设置包含无效字段。')
}

// A broken workflow or unavailable harness should not hide healthy choices.
function eligible(items, resolve) {
  return items.flatMap(item => {
    try { return [reference(resolve(item))] }
    catch (error) {
      if (error.status === 404 || error.status === 409) return []
      throw error
    }
  })
}

function classificationSettings({ labelOptions = [], autoPriority = false }) {
  check(typeof autoPriority === 'boolean', '请确认是否允许分配助手设置优先级。')
  const labels = list(labelOptions, '候选标签', 32).map(value => {
    const label = field(value, '候选标签', 24)
    check(!/[,，\r\n\u2028\u2029]/.test(value), '候选标签不能包含逗号或换行。')
    return label
  })
  return { labelOptions: distinct(labels, '候选标签'), autoPriority }
}

export function createRoutingPolicy(store, access, workflows) {
  function settings(p) {
    const local = p && store.all(p,'routing-settings')[0]
    if (!p || p===WORKSPACE_SCOPE || (local && local.mode!=='inherit')) return local || disabled()
    const shared = store.all(WORKSPACE_SCOPE,'routing-settings')[0]
    const revision = (local?.revision ?? 0) + (shared?.revision ?? 0)
    const off = { ...disabled(), inherited:true, revision }
    if (!shared || shared.mode==='off') return off
    if (shared.problem) return {...off,problem:'工作空间分流配置需要重新确认。'}
    // Inherit the rule, never the ability to invoke a different context.
    // A missing grant leaves new tickets for manual triage.
    try {
      const botId = workflows.projectAgent(p,shared.botId,shared.botRevision)
      const localTargets = shared.targets.filter(t=>t.kind!=='project')
      if (!localTargets.length) return off
      const targets = localTargets.map(t=> t.kind==='bot'
        ? {...t,id:workflows.projectAgent(p,t.id,t.revision)} : t)
      const effective = {...shared,inherited:true,revision,botId,targets}
      bindings(p,effective)
      return effective
    } catch (error) {
      if (![403,404,409].includes(error.status)) throw error
      return {...off,problem:'缺少项目授权或可用的分流目标，已保留人工分配。'}
    }
  }

  function agent(p, bot) {
    if (p === WORKSPACE_SCOPE) check(bot.workspaceShared && !bot.missingBinding,'分流需要已允许工作空间派工的智能体。',409)
    check(bot.deviceId, '分流需要已绑定设备的智能体。', 409)
    const device = store.get(p, 'device', bot.deviceId)
    check(!device.revoked, '分流所需设备已停用。', 409)
    compatible(device, { mode: 'text' })
    return { bot, device, harness: selectHarness(device, bot) }
  }

  function workflow(p, ref) {
    return workflows.resolve(p, { workflowId: ref.id, workflowRevision: ref.revision })
  }

  function permitted(p, target, actor) {
    if (target.kind === 'project') return p===WORKSPACE_SCOPE && !!actor && access.allowed(actor,target.id,'dispatch')
    if (target.kind === 'member') return true
    const steps = target.kind === 'workflow' ? workflows.lookup(p,target.id).steps : [{ botId: target.id }]
    return steps.every(step => canInvoke(store.get(p, 'bot', step.botId), actor))
  }

  function options(p, actor) {
    if (!p) return { agents: [], targets: [] }
    const agents = eligible(store.all(p, 'bot').filter(bot => canInvoke(bot, actor)), bot => agent(p, bot).bot)
    const flows = eligible(workflows.list(p), flow => workflow(p, flow))
    const projects = p === WORKSPACE_SCOPE && actor ? access.dispatchProjects(actor) : []
    const targets = [
      ...access.dispatchMembers(p).map(member => ({ kind: 'member', ...member })),
      ...agents.map(bot => ({ kind: 'bot', ...bot })),
      ...flows.map(flow => ({ kind: 'workflow', ...flow })),
    ]
    return { agents, targets: [
      ...projects.map(project => ({ kind: 'project', ...project })),
      ...targets.filter(t => permitted(p, t, actor)),
    ] }
  }

  function bindings(p, policy) {
    check(access.manages(policy.actor, policy.inherited ? WORKSPACE_SCOPE : p), '分流配置人已无管理权限。', 403)
    check(['suggest', 'auto'].includes(policy.mode), '项目未启用智能分流。', 409)
    const bot = store.get(p, 'bot', policy.botId)
    current(bot.revision, policy.botRevision)
    requireInvocation(bot, policy.actor)
    const classifier = agent(p, bot)
    const candidates = list(policy.targets, '分流目标', 32)
    check(candidates.length, '请至少选择一个分流目标。')
    const people = candidates.some(t => t?.kind === 'member') ? access.dispatchMembers(p) : []
    const projects = p === WORKSPACE_SCOPE && candidates.some(t => t?.kind === 'project')
      ? access.dispatchProjects(policy.actor) : []
    const targets = candidates.map(item => {
      check(item && typeof item === 'object', '分流目标无效。')
      const { kind, id, revision } = item
      const hint = field(item.hint, '分流目标说明', 300, true)
      if (kind === 'project') {
        const project = projects.find(item => item.id === id)
        check(project, '项目不在可分配范围内。', 403)
        return {kind,...project,hint}
      }
      if (kind === 'member') {
        const person = people.find(u => u.id === id)
        check(person, '分流成员已不具备本项目派工权限。', 409)
        return { kind, ...person, hint }
      }
      check(kind === 'bot' || kind === 'workflow', '请选择成员、智能体或工作流。')
      const target = kind === 'bot' ? store.get(p, 'bot', id) : workflow(p, item)
      check(permitted(p, item, policy.actor), '你没有调用该分流目标中智能体的权限。', 403)
      if (kind === 'bot') {
        current(target.revision, revision)
        agent(p, target)
      }
      const self = kind === 'bot' ? id === bot.id : target.steps.some(step => step.botId === bot.id)
      check(!self, '分流智能体不能接单或参与目标工作流。', 409)
      return { kind, ...reference(target), hint }
    })
    return { classifier, targets: distinct(targets, '分流目标', t => t.kind + ':' + t.id) }
  }

  // The caller owns the command receipt and transaction. Turning routing off
  // must remain possible after a selected device or project member disappears.
  function configure(p, user, input) {
    fields(input, ['operationId', 'revision', 'mode', 'botId', 'botRevision', 'instructions', 'targets', 'labelOptions', 'autoPriority'])
    check(access.manages(user.id, p), '仅管理员可配置分流。', 403)
    current(settings(p).revision, input.revision)
    const next = { ...disabled(), mode: input.mode, actor: user.id, revision: input.revision + 1 }
    if (input.mode === 'inherit') {
      check(p!==WORKSPACE_SCOPE,'工作空间无上级分流规则。')
      store.put(p,'routing-settings',next)
      return settings(p)
    }
    if (input.mode !== 'off') {
      check(['suggest', 'auto'].includes(input.mode), '分流模式无效。')
      for (const item of list(input.targets, '分流目标', 32)) {
        fields(item, ['member','project'].includes(item?.kind) ? ['kind', 'id', 'hint'] : ['kind', 'id', 'revision', 'hint'])
      }
      const { classifier: { bot }, targets } = bindings(p, { ...input, actor: user.id })
      Object.assign(next, classificationSettings(input), { botId: bot.id, botName: bot.name, botRevision: bot.revision,
        instructions: field(input.instructions, '项目分流规则', 2000, true), targets })
    }
    return store.put(p, 'routing-settings', next)
  }

  function validate(p, policy) {
    check(policy.mode !== 'off', '项目已关闭 Triage Agent。', 409)
    check(!policy.problem, policy.problem, 409)
    const { classifier, targets } = bindings(p, policy)
    return { ...classifier, targets }
  }

  // Keep alias positions stable even if the initiator cannot see a project.
  function prompt(p, ticket, policy, binding = validate(p, policy)) {
    const choices = binding.targets.map(item =>
      item.kind !== 'project' || permitted(p, item, policy.initiator) ? item : null)
    return routingPrompt(ticket, policy, binding.bot, choices)
  }

  return { settings, options, configure, validate, prompt, parse, permitted }
}
