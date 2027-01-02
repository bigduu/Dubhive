import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke, requireInvocation } from './bot-access.js'
import { check, current } from './data.js'
import { compatible } from './git.js'
import { harnessChanged, selectHarness } from './harnesses.js'
import { squadBlock } from './squad-plan.js'
import { hasNativeSession, threadFor } from './threads.js'
import { canContinue, returnStep } from './workflow-run.js'

export function checkResume(p, actor, ticketId, target, workflow, source) {
  check(!source.authorityLost && (p !== WORKSPACE_SCOPE || source.actor === actor), '原会话授权已变化。', 409)
  threadFor({ticketId, ...target, workflow},source)
}

export function dispatchBindings(store, { allowed, resolveWorkflow, lookupWorkflow }) {
  function binding(p, step, actor, repo) {
    const bot = requireInvocation(store.get(p, 'bot', step.botId), actor)
    current(bot.revision, step.botRevision)
    check(bot.deviceId, '请先为智能体指定执行设备。', 409)
    const device = store.get(p, 'device', bot.deviceId)
    check(!device.revoked, '所选执行设备已停用。', 409)
    const selected = selectHarness(device, bot)
    compatible(device, step, repo)
    return { botId: bot.id, botRevision: bot.revision, botName: bot.name,
      deviceId: device.id, deviceName: device.name, harness: selected.name,
      ...(selected.id && { harnessId: selected.id }),
      ...(selected.bindingVersion && { bindingVersion:selected.bindingVersion }),
      ...(device.machine && { machine: device.machine }),
      ...(device.checkoutId && {checkoutId:device.checkoutId}),
      ...(device.git && { gitTransport: device.git.transport ?? 'local' }) }
  }

  function frozenTarget(p, step, actor, repo) {
    const target = binding(p, step, actor, repo)
    current(target.deviceId, step.deviceId)
    current(target.checkoutId,step.checkoutId)
    current(target.bindingVersion,step.bindingVersion)
    current(target.harness, step.harness)
    if (step.harnessId) current(target.harnessId, step.harnessId)
    return target
  }

  function targets(p, input, actor) {
    check(allowed(actor,p,'dispatch'), '缺少派工权限。', 403)
    const plan = resolveWorkflow(p, input)
    check(plan ? input.botId == null && input.botRevision == null : input.workflowRevision == null,
      '请选择工作流或单个智能体。')
    if (!plan) {
      const { botId, botRevision } = input
      return { plan, target:binding(p,{botId,botRevision},actor) }
    }
    const bindings = plan.steps.map(step => binding(p,step,actor))
    const steps = plan.steps.map((step,i) => ({...step,...bindings[i]}))
    return { plan, steps, target:bindings[0] }
  }

  // Confirmed runs keep their ordered steps when the template changes. A
  // deliberate new turn also requires confirmation of the current revision.
  function blocked(p, a, device, continuing = false) {
    const unavailable = squadBlock(store,allowed,p,a)
    if (unavailable) return unavailable
    if (a.thread?.previousId && !a.nativeSessions) return '旧版续接任务无法原生恢复，请重新派工。'
    const flow = a.workflow
    // A standalone project assignment already contains its immutable prompt.
    // Workflow, workspace and native turns must still match the pinned recipe.
    const pinned = flow || p === WORKSPACE_SCOPE || a.thread?.previousId || continuing
    for (const step of flow?.steps ?? [a]) {
      if (step.humanStep && !allowed(step.humanStep.memberId,p,'review'))
        return '人工处理人已失去验收权限，请重新确认工作流。'
      const bot = store.get(p,'bot',step.botId)
      if (!canInvoke(bot,a.actor)) return '派工人已失去智能体调用权限。'
      if (pinned && (bot.revision !== step.botRevision || bot.deviceId !== step.deviceId))
        return '智能体版本或执行设备已变化。'
      const bound = step.deviceId === device.id ? device : store.get(p,'device',step.deviceId)
      if (bound.revoked) return '所选执行设备已停用。'
      if (bound.repositoryUnavailable || step.checkoutId !== bound.checkoutId)
        return '项目仓库授权已变化，请重新确认工作流。'
      if (harnessChanged(bound,flow ? {...step,mcp:bot.mcp,modelId:bot.modelId} : a)) return '绑定的执行端不可用或能力已变化，请重新确认。'
    }
    if (flow) {
      try {
        const plan = lookupWorkflow(p,flow.id)
        if (plan.disabled) return '项目已停用此工作流。'
        if (continuing) current(plan.revision,flow.revision)
      } catch (error) {
        if (![404,409].includes(error.status)) throw error
        return '工作流授权已变化，请重新确认。'
      }
    }
    return null
  }

  function permitted(p, a, actor) {
    return (a.workflow?.steps ?? [a]).every(step => canInvoke(store.get(p, 'bot', step.botId), actor))
  }

  function continuation(p, ticket, latest, stepAt, actor) {
    if (!canContinue(ticket,latest) || latest.ticketId !== ticket.id) return null
    if (p === WORKSPACE_SCOPE && latest.actor !== actor) return null
    if (latest.autonomy && latest.autonomy.phase !== 'review') return null
    if (!allowed(actor,p,'dispatch')) return null
    const flow = latest.workflow
    const index = flow && returnStep(flow)
    const source = flow ? stepAt(flow.runId,index) : latest
    if (!hasNativeSession(source) || source.ticketId !== ticket.id) return null
    try {
      if (blocked(p,{...latest,actor},store.get(p,'device',latest.deviceId),true)) return null
      const target = frozenTarget(p,flow ? flow.steps[index] : source,actor,latest.git)
      // Use the same thread constraints for the UI affordance and for enqueue.
      checkResume(p,actor,ticket.id,target,flow && {...flow,index},source)
      return { source, target, index }
    } catch (error) {
      if (![403,404,409].includes(error.status)) throw error
      return null
    }
  }

  return { targets, frozenTarget, blocked, permitted, continuation }
}
