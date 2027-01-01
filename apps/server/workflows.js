import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke, requireInvocation } from './bot-access.js'
import { assertMapping } from './repositories.js'
import { compatible } from './git.js'
import { selectHarness } from './harnesses.js'
import { check, current, field, id, list, requireRole } from './data.js'

function builtin(id, name, steps) {
  return { id, name, revision: 1, builtin: true,
    steps: steps.map(([name, instructions]) => ({ name, instructions })) }
}

const presets = [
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

// Projects have non-empty IDs. Only explicitly published templates use this namespace.
const space = ''
const documentKeys = ['operationId', 'id', 'revision', 'name', 'steps', 'maxReworks']
const stepKeys = ['name', 'instructions', 'mode', 'onFailure', 'reviewRequired', 'boardStage', 'humanStep']
const resourceId = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i

function fields(data, allowed) {
  check(data && typeof data === 'object' && !Array.isArray(data) &&
    Object.keys(data).every(key => allowed.includes(key)), '工作流字段无效，请检查是否包含多余的绑定信息。')
}

function nameOf(value) {
  const name = field(value, '名称', 40).normalize('NFC')
  check(!/\p{Cc}/u.test(name), '名称请勿使用控制字符。')
  return name
}

export function createWorkflows(store, db) {
  // A named human interlude requires a work product. Like an approval, only
  // a current project reviewer can release it to the next agent.
  const reviewers = db?.query(`SELECT DISTINCT u.id,u.name FROM access_users u JOIN access_ticket_roles r
    ON r.userId=u.id WHERE r.projectId=? AND (r.role IN ('owner','reviewer') OR r.projectId='${WORKSPACE_SCOPE}') ORDER BY u.name,u.id`)
  function verifyHuman(p, key) {
    const member = reviewers?.all(p).find(row => row.id === key)
    check(member, '请选择当前项目中有验收权限的人工处理人。',409)
    return member
  }

  function humanStep(p, value, publish) {
    fields(value, publish ? ['name','instructions'] : ['name','instructions','memberId'])
    const result = { name:nameOf(value.name), instructions:field(value.instructions,'人工处理要求',2000) }
    if (!publish) {
      const member = verifyHuman(p, field(value.memberId,'人工处理人',64))
      Object.assign(result,{ memberId:member.id, memberName:member.name })
    }
    return result
  }
  // Resolve each workspace reference against the destination's current grant.
  // Never reuse another project's handle, checkout, member list or credentials.
  function projectAgent(p, key, revision) {
    const source = store.get(WORKSPACE_SCOPE,'bot',key)
    check(source.workspaceShared && !source.missingBinding && source.revision === revision,
      '工作空间智能体授权或版本已变化。',409)
    const grant = db.query(`SELECT CASE WHEN direct THEN resource ELSE id END handle FROM resource_grants
      WHERE kind='bot' AND target=? AND resourceId=? AND revision=? AND revokedAt IS NULL`).get(p,key,revision)
    check(grant,'项目尚未授权所需的工作空间智能体。',409)
    return grant.handle
  }

  function inProject(p, flow) {
    const steps = flow.steps.map(s=>({...s,botId:projectAgent(p,s.botId,s.botRevision)}))
    return verifyBindings(p,{...flow,steps,workspace:true})
  }

  function listFlows(p) {
    if (!p) return []
    const local = store.all(p,'workflow')
    if (p !== WORKSPACE_SCOPE) for (const flow of store.all(WORKSPACE_SCOPE,'workflow')) {
      if (flow.disabled) continue
      try { local.push(inProject(p,flow)) }
      catch (error) { if (![404,409].includes(error.status)) throw error }
    }
    return local
  }

  function lookup(p,key) {
    if (p !== WORKSPACE_SCOPE) {
      const flow = store.all(WORKSPACE_SCOPE,'workflow').find(f=>f.id===key)
      if (flow) return inProject(p,flow)
    }
    return store.get(p,'workflow',key)
  }

  function settings(p, flows) {
    const row = p && store.all(p,'workflow-settings')[0]
    const revision = row?.revision ?? 0
    if (p && p !== WORKSPACE_SCOPE && (!row || row.inherit)) {
      const shared = store.all(WORKSPACE_SCOPE,'workflow-settings')[0]
      if (shared || row) {
        const active = shared?.defaultId && (flows ?? listFlows(p)).some(f=>f.id===shared.defaultId)
        return {revision:revision+(shared?.revision ?? 0), defaultId:active ? shared.defaultId : null, inherited:true}
      }
    }
    return { revision, defaultId:row?.defaultId ?? null }
  }

  function snapshot(p, manage = false, actor) {
    const flows = listFlows(p).filter(flow=> p!==WORKSPACE_SCOPE || manage ||
      (!flow.disabled && flow.steps.every(s=>canInvoke(store.get(p,'bot',s.botId),actor))))
    return {
      ...(p && manage && reviewers && { workflowReviewers:reviewers.all(p) }),
      workflowTemplates: p ? [...structuredClone(presets), ...store.all(space, 'workflow-template')] : [],
      workflows: flows,
      workflowSettings: settings(p,flows),
    }
  }

  function verifyBindings(p, flow, saving=false) {
    check(!flow.disabled, '工作流已停用。', 409)
    let repo
    for (const step of flow.steps) {
      if (step.humanStep) verifyHuman(p,step.humanStep.memberId)
      const bot = store.get(p, 'bot', step.botId)
      if (p === WORKSPACE_SCOPE) check(bot.workspaceShared && !bot.missingBinding,'工作流需要已允许工作空间派工的智能体。',409)
      current(bot.revision, step.botRevision)
      check(bot.deviceId, '请为每个步骤选择已绑定设备的智能体。', 409)
      const device = store.get(p, 'device', bot.deviceId)
      check(!device.revoked, '智能体的设备授权已撤销。', 409)
      selectHarness(device, bot)
      repo = compatible(device, step, repo)
      assertMapping(store,p,device)
      if (saving && device.checkoutId) step.checkoutId=device.checkoutId
      else current(step.checkoutId,device.checkoutId)
    }
    return flow
  }

  function resolve(p, input) {
    // The default is a UI suggestion. A legacy single-agent request stays single-agent.
    if (!Object.hasOwn(input, 'workflowId') && !Object.hasOwn(input, 'workflowRevision')) return null
    const flow = lookup(p,field(input.workflowId, '工作流编号', 160))
    current(flow.revision, input.workflowRevision)
    return verifyBindings(p, flow)
  }

  function setDefault(p, revision, defaultId) {
    current(settings(p).revision, revision)
    if (defaultId !== null) verifyBindings(p, lookup(p,defaultId))
    const next = { revision: revision + 1, defaultId }
    store.put(p, 'workflow-settings', { id: 'settings', ...next })
    return next
  }

  function disable(p, data) {
    // A broken binding must never prevent an administrator from stopping a workflow.
    fields(data, ['operationId', 'id', 'revision', 'disabled'])
    const flow = store.get(p, 'workflow', data.id)
    current(flow.revision, data.revision)
    const selected = settings(p)
    if (selected.defaultId === flow.id) setDefault(p, selected.revision, null)
    return store.put(p, 'workflow', { ...flow, revision: flow.revision + 1, disabled: true })
  }

  function save(p, data, publish) {
    fields(data, publish ? documentKeys : [...documentKeys, 'disabled'])
    check(data.disabled === undefined || data.disabled === false, '停用设置无效。')
    const kind = publish ? 'workflow-template' : 'workflow'
    if (publish) check(!presets.some(t => t.id === data.id), '内置模板不可修改。', 409)
    const prior = data.id === undefined ? null : store.get(p, kind, data.id)
    current(prior?.revision, data.revision)
    const name = nameOf(data.name)
    const steps = list(data.steps, '步骤', 8).map(item => {
      fields(item, publish ? stepKeys : [...stepKeys, 'botId', 'botRevision'])
      const step = { name: nameOf(item.name), instructions: field(item.instructions, '步骤说明', 2000, true) }
      if (item.boardStage !== undefined) step.boardStage = nameOf(item.boardStage)
      if (item.humanStep !== undefined) {
        check(item.reviewRequired === true,'人工处理步骤须等待处理结果。')
        step.humanStep = humanStep(p,item.humanStep,publish)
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
    const entry = { id: prior?.id ?? id(), revision: (prior?.revision ?? 0) + 1, name, steps }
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
      return store.put(space, kind, { ...entry, builtin: false })
    }
    if (p === WORKSPACE_SCOPE) check(!git,'Git 工作流需要项目仓库。',409)
    return store.put(p, kind, verifyBindings(p, { ...entry, disabled: false },true))
  }

  function command({ projectId: p, user, permissions }, path, input) {
    check(p, '未找到项目。', 404)
    requireRole(permissions, 'manage')
    const publish = path === 'workflows/templates'
    if (publish) check(user.admin === true, '仅空间管理员可发布模板。', 403)
    return store.once(p, user.id, path, input, () => {
      if (path === 'workflows/default') {
        if (input.inherit === true) {
          fields(input,['operationId','revision','inherit'])
          check(p !== WORKSPACE_SCOPE,'工作空间无上级工作流。')
          current(settings(p).revision,input.revision)
          store.put(p,'workflow-settings',{id:'settings',inherit:true,revision:input.revision+1})
          return settings(p)
        }
        fields(input, ['operationId', 'revision', 'defaultId'])
        return setDefault(p, input.revision, input.defaultId)
      }
      check(path === 'workflows' || publish, '操作不存在。', 404)
      if (!publish && input.disabled === true) return disable(p, input)
      if (p===WORKSPACE_SCOPE && !publish) {
        for (const step of list(input.steps,'步骤',8)) requireInvocation(store.get(p,'bot',step?.botId),user.id)
      }
      return save(publish ? space : p, input, publish)
    })
  }

  return { snapshot, command, resolve, list:listFlows, lookup, settings, projectAgent }
}
