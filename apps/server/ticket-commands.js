import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, field, id, now } from './data.js'
import { active, pending } from './assignment-queue.js'
import { hasRoute, passedFinalStep } from './workflow-run.js'
import { manualColumn } from './columns.js'
import { publicAssignment } from './work-snapshot.js'
import { verifyStageMove } from './stage-move.js'

// Interactive and automatic requests share the same access, receipt and version checks.
// Only the server can supply the execution scope or authorize an automatic return.
export function ticketCommands(store, { access, layout, workflows, rules, attach, creation,
  planning, dispatch, routing, controls, squad, duplicate, update }) {
  function once(scope, path, input, execute) {
    const { projectId:p, user } = scope
    check(input.projectId === undefined || input.projectId === (p === WORKSPACE_SCOPE ? null : p),
      '请使用移动工单操作更改项目。',409)
    return store.once(p, user.id, path, input, execute)
  }

  function createTicket(scope, input) {
    access.authorize(scope, 'dispatch')
    return once(scope, 'tickets', input, () => {
      const board = { ...scope, ...layout(scope.projectId) }
      const ticket = creation.createTicket(board, input)
      if (input.children !== undefined) creation.addChildren(board, ticket, input)
      if (input.attachments !== undefined) attach(board, ticket.id, input.attachments)
      return ticket
    })
  }

  function change(scope, ticketId, action, input, automaticReturn = false) {
    const { projectId:p, permissions, user } = scope
    const review = action === 'review' || (action === 'comment' && permissions.includes('review'))
    access.authorize(scope, action === 'resolve' ? 'manage' : review ? 'review' : 'dispatch')
    return once(scope, 'tickets/' + ticketId + '/' + action, input, () => {
      const t = store.get(p, 'ticket', ticketId)
      current(t.version, input.version)
      const board = ['children','duplicate','review','cancel'].includes(action) || Object.hasOwn(input,'stageTarget')
        ? { ...scope, ...layout(p) } : scope
      if (action === 'children') return creation.addChildren(board, t, input)
      if (Object.hasOwn(input, 'stageTarget')) verifyStageMove({ store, controls, rules, workflows }, board, t, action, input)
      if (action === 'duplicate') return duplicate(board, t, input)
      check(t.status !== 'duplicate' || action === 'comment','请先取消重复标记。',409)
      if (action === 'routing') return routing.decide(p, t, user, input)
      if (action === 'triage' || action === 'edit') {
        const result = action === 'edit' ? planning.save(p, user, input, t) : planning.triage(p, t, user, input)
        if (result.parentId !== t.parentId && t.parentId) squad.detached(p,t)
        if (result.version !== t.version) routing.override(p, t, user)
        return result
      }
      if (action === 'comment') return planning.comment(p, t, user, input)
      if (['submit', 'dispatch', 'continue'].includes(action)) routing.override(p, t, user)
      if (action === 'submit') return planning.submit(p, t, user, input)
      if (action === 'dispatch' || action === 'continue') planning.ready(p, t)
      if (action === 'dispatch') return publicAssignment(p,dispatch.start(p, t, input, user.id, board))
      if (action === 'continue') check(t.assignmentId, '此工单还没有可继续的派工。', 409)
      const a = store.get(p, 'assignment', t.assignmentId)
      if (action === 'interrupt') return controls.requestStop(p, a, user, input)
      if (action === 'resolve') return controls.resolve(p, a, user, input)
      if (action === 'continue') return publicAssignment(p,dispatch.followUp(p, t, a, input, user.id, automaticReturn))
      if (action === 'stop') {
        if (a.status==='waiting' && a.autonomy) return squad.stop(p,a,user,input)
        check(a.workflow && active.includes(a.status) && !a.handoffStopped &&
          hasRoute(a.workflow), '当前没有可停止的后续交接。', 409)
        a.handoffStopped = true
        a.notice = '已停止后续交接。当前步骤仍可能在执行，交付后请人工核对。'
        return update(p, a, a.status)
      }
      if (action === 'cancel') {
        check(pending.includes(a.status), '已开始或已结束，不能取消预约。', 409)
        return update(p, a, 'cancelled', 'backlog', manualColumn(board.boardColumns, input.columnId))
      }
      check(action === 'review', '操作不存在。', 404)
      return reviewTicket(board, t, a, input)
    })
  }

  function reviewTicket({ projectId:p, user, permissions, boardColumns }, t, a, input) {
    if (!a.pendingReview && input.assignmentId !== undefined) current(a.id, input.assignmentId)
    check(a.status === 'review' && t.status === 'review' && a.summary, '没有可供验收的交付。', 409)
    if (a.pendingReview) {
      if (input.decision !== 'rework') return dispatch.decide(p, a, user, input)
      const handler = a.workflow.steps[a.workflow.index].humanStep
      check(!handler || handler.memberId === user.id || (permissions.includes('manage') && access.manages(user.id,p)),
        '请由指定处理人或项目管理员中止该人工步骤。',403)
      current(a.id, input.assignmentId)
      delete a.pendingReview
    }
    const accept = input.decision === 'accept'
    check(!accept || !a.autonomy || a.autonomy.phase==='review','小队尚未完成汇总，请退回待办后处理。',409)
    if (accept && a.workflow) check(!rules.gated(p,t.id,a.workflow.runId),'请先等待 CI 通过或取消自动修复。',409)
    if (accept && a.workflow?.steps.some(step => step.reviewRequired)) {
      check(passedFinalStep(a),
        '必须完成审查和后续步骤才能验收。', 409)
    }
    check(!accept || !a.git || passedFinalStep(a),
      'Git 工作流尚未通过，请退回后重新派工。', 409)
    check(accept || input.decision === 'rework', '验收决定无效。')
    Object.assign(a, { decision: input.decision, reviewer: user.name, reviewerId: user.id, reviewedAt: now(),
      note: field(input.note, '验收意见', 2000, accept && !a.handoffStopped) })
    if (!accept) return update(p, a, 'rework', 'backlog', manualColumn(boardColumns, input.columnId))
    const accepted=update(p,a,'accepted')
    squad.accepted(p,accepted)
    return accepted
  }

  function command(scope, path, input) {
    const { projectId:p, user } = scope
    if (path === 'tickets') return createTicket(scope, input)
    if (path === 'tickets/triage-settings') return routing.configure(scope, input)
    if (path === 'tickets/intake') {
      access.authorize(scope, 'manage')
      return store.once(p, user.id, path, input, () => controls.changeIntake(p, user, input))
    }
    if (path === 'goals') {
      access.authorize(scope, 'dispatch')
      return store.put(p, 'goal', { id:id(), title:field(input.title, '目标', 160) })
    }
    const match = /^tickets\/([^/]+)\/(dispatch|continue|review|cancel|stop|edit|comment|submit|interrupt|resolve|triage|routing|children|duplicate)$/.exec(path)
    check(match, '操作不存在。', 404)
    return change(scope, match[1], match[2], input)
  }

  return {
    command, createTicket,
    editTicket: (scope, id, input) => change(scope, id, 'edit', input),
    commentTicket: (scope, id, input) => change(scope, id, 'comment', input),
    dispatchTicket: (scope, id, input) => change(scope, id, 'dispatch', input),
    continueTicket: (scope, id, input, automaticReturn) => change(scope, id, 'continue', input, automaticReturn),
  }
}
