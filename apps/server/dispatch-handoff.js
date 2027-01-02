import { checkResume } from './dispatch-bindings.js'
import { check, current, field, now } from './data.js'
import { hasNativeSession } from './threads.js'
import { receiptHandoff, transition } from './workflow-run.js'

export function dispatchHandoff(store, { history, enqueue, allowed, frozenTarget, blocked }) {
  // Called inside the same SQLite transaction as the device receipt. Finish
  // the current assignment before inserting its successor (one in flight).
  function advance(p, a, device) {
    const flow = a.workflow
    if (!flow) return false
    const stop = message => {
      a.handoffStopped = true
      a.notice = message + ' 已停止自动交接，请人工核对交付。'
      return false
    }
    const plan = transition(a)
    a.outcome = plan.outcome
    if (plan.action === 'complete') return false
    if (a.authorityLost || device.revoked || !allowed(a.actor, p, 'dispatch')) {
      return stop('本轮派工人或设备授权已变化。')
    }
    if (a.handoffStopped) return stop(a.stopReason || '派工人已要求停止。')
    const reason = blocked(p, a, device)
    if (reason) return stop(reason)
    if (plan.action === 'stop') return stop(plan.reason)
    if (plan.action === 'review') {
      a.pendingReview = true
      return false
    }
    const { workflow } = plan
    const { index, sequence } = workflow
    const returning = plan.action === 'return'
    const prior = history.results(p, a.ticketId, flow.runId)
    let target, resume
    try {
      target = frozenTarget(p, flow.steps[index], a.actor, a.git)
      if (returning) {
        const previous = prior.findLast(row => row.step === index)
        check(previous?.summary, '原步骤没有交付。', 409)
        const source = store.get(p, 'assignment', previous.id)
        // Only pre-thread clients retain their independent dispatch behavior.
        if (a.decision === 'return' || source.sessions || source.sessionMode) {
          if (!hasNativeSession(source)) return stop('原步骤使用旧版会话，无法原生恢复，请退回后重新派工。')
          checkResume(p,a.actor,a.ticketId,target,workflow,source)
          resume = source
        }
      }
    } catch (error) {
      if (![404, 409].includes(error.status)) throw error
      return stop('下一步的智能体、设备或执行端已变化，请重新确认绑定。')
    }
    const ticket = store.get(p, 'ticket', a.ticketId)
    current(ticket.assignmentId, a.id)
    current(prior.length, sequence)
    const text = receiptHandoff(a, prior, resume)
    if (Buffer.byteLength(text) > 128 * 1024) return stop('上游交付合计超过 128 KB，未截断转发。')
    const brief = !resume && store.get(p, 'workflow-run', flow.runId).brief
    if (a.progress) delete a.progress.preview
    store.put(p, 'assignment', { ...a, status: returning ? 'returned' : 'handed_off',
      ...(returning && { returnTo: index }), updatedAt: a.reviewedAt ?? a.completedAt })
    const metadata = { actor: a.actor, generation: a.generation + 1,
      ...(a.squadPlanId && {squadPlanId:a.squadPlanId}), knowledge: a.knowledge, overviewRevision: a.overviewRevision }
    enqueue(p, ticket, metadata, target, { brief, prior: text, previous: a, resume, workflow })
    return true
  }

  // A reviewer's vote confirms only this receipt. Keep the original
  // dispatcher's authority and frozen plan for the subsequent execution.
  function decide(p, a, user, input) {
    current(a.id, input.assignmentId)
    check(input.decision === 'approve' || input.decision === 'return', '请先审查当前交付，再交接下一步。', 409)
    const human = a.workflow.steps[a.workflow.index].humanStep
    if (human) check(human.memberId === user.id,'请由指定的人工处理人提交结果。',403)
    const device = store.get(p, 'device', a.deviceId)
    Object.assign(a, { decision: input.decision, reviewer: user.name, reviewerId: user.id, reviewedAt: now(),
      note: field(input.note, human ? '人工处理结果' : '审查意见', 2000, !human && input.decision === 'approve') })
    delete a.pendingReview
    check(advance(p, a, device), a.notice || '当前交付不能继续，请核对工作流。', 409)
    return store.get(p, 'ticket', a.ticketId)
  }

  return { advance, decide }
}
