import { workflowReviewers } from './storage/access.js'
import { projectAgent } from './project-agent.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke, requireInvocation } from './bot-access.js'
import { assertMapping } from './repositories.js'
import { compatible } from './git.js'
import { selectHarness } from './harnesses.js'
import { check, current, field } from './data.js'

export function workflowBindings(store, db) {
  // A named human interlude requires a work product. Like an approval, only
  // a current project reviewer can release it to the next agent.
  const reviewers = workflowReviewers(db)
  function verifyHuman(p, key) {
    const member = reviewers(p).find(row => row.id === key)
    check(member, '请选择当前项目中有验收权限的人工处理人。',409)
    return member
  }

  function verify(p, flow, author) {
    check(!flow.disabled, '工作流已停用。', 409)
    let repo
    for (const step of flow.steps) {
      if (step.humanStep) step.humanStep.memberName = verifyHuman(p, step.humanStep.memberId).name
      const bot = store.get(p, 'bot', step.botId)
      if (author && p === WORKSPACE_SCOPE) requireInvocation(bot, author)
      if (p === WORKSPACE_SCOPE) check(bot.workspaceShared && !bot.missingBinding,'工作流需要已允许工作空间派工的智能体。',409)
      current(bot.revision, step.botRevision)
      check(bot.deviceId, '请为每个步骤选择已绑定设备的智能体。', 409)
      const device = store.get(p, 'device', bot.deviceId)
      check(!device.revoked, '智能体的设备授权已撤销。', 409)
      selectHarness(device, bot)
      repo = compatible(device, step, repo)
      assertMapping(store,p,device)
      if (author && device.checkoutId) step.checkoutId = device.checkoutId
      else current(step.checkoutId,device.checkoutId)
    }
    return flow
  }

  // Resolve all steps against this destination each time. Never persist a
  // project's handles or its reviewer names in the workspace definition.
  function inProject(p, flow) {
    const steps = flow.steps.map(step => ({
      ...step, botId:projectAgent(db, store, p, step.botId, step.botRevision),
      ...(step.humanStep && { humanStep:{...step.humanStep} }),
    }))
    return verify(p, { ...flow, steps, workspace:true })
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
    check(p, '未找到工作流。', 404)
    if (p !== WORKSPACE_SCOPE) {
      const flow = store.all(WORKSPACE_SCOPE,'workflow').find(f=>f.id===key)
      if (flow) return inProject(p,flow)
    }
    return store.get(p,'workflow',key)
  }

  function visible(p, manage, actor) {
    return listFlows(p).filter(flow => p !== WORKSPACE_SCOPE || manage ||
      (!flow.disabled && flow.steps.every(s => canInvoke(store.get(p, 'bot', s.botId), actor))))
  }

  function active(p, key) {
    const flow = lookup(p, key)
    return flow.workspace ? flow : verify(p, flow)
  }

  function resolve(p, input) {
    // A suggested default is never an implicit dispatch instruction.
    if (!Object.hasOwn(input, 'workflowId') && !Object.hasOwn(input, 'workflowRevision')) return null
    const flow = active(p, field(input.workflowId, '工作流编号', 160))
    current(flow.revision, input.workflowRevision)
    return flow
  }

  return { reviewers, verify, list:listFlows, lookup, visible, active, resolve }
}
