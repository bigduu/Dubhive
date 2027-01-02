import { waitStore } from './storage/wait.js'
import { check, current, field } from './data.js'

// Conditions only determine readiness. The caller authorizes and dispatches
// in the same write transaction, using the ordinary dispatch/continue commands.
export function createWaitConditions(db, store, access, continuation) {
  const waits = waitStore(db)

  function member(p, key) {
    check(access.allowed(key,p,'dispatch') || access.allowed(key,p,'review'), '指定成员没有当前项目的评论权限。',409)
    return waits.memberName(key)
  }

  function source(p, ticket, actor) {
    const latest = store.get(p,'assignment',ticket.assignmentId)
    const selected = continuation(p, ticket, latest, (run, index) =>
      waits.completedStep(p, ticket.id, run, index), actor)
    check(selected, '当前交付不可续接或仍需人工审查。',409)
    return { id:selected.source.id, sha:latest.git?.head }
  }

  function configure({ projectId:p, user }, input) {
    const ticket = store.get(p,'ticket',input.ticketId)
    current(ticket.version,input.version)
    check(ticket.status === 'backlog' || ticket.status === 'review', '只能等待待办或可续接的待验收工单。',409)
    const rule = { ticketId:ticket.id, version:ticket.version }
    const resume = ticket.status === 'review' && source(p,ticket,user.id)
    if (resume) Object.assign(rule, { assignmentId:resume.id, latestId:ticket.assignmentId, waitActor:user.id })
    if (input.kind === 'children') {
      check(waits.children(p,ticket.id).total, '请先为此工单添加子工单。',409)
      return { ...rule, childRevision:waits.childRevision(p,ticket.id) }
    }
    if (input.kind === 'reply') {
      const memberId = field(input.memberId,'指定成员',64)
      const commentId = input.commentId ?? null
      if (commentId !== null) {
        const event = store.get(p,'activity',commentId)
        check(event.kind === 'comment' && event.ticketId === ticket.id,'请选择此工单下的评论。',409)
      }
      // Store a stable activity id. Timestamps can tie, and SQLite may
      // renumber implicit rowids during maintenance between polling cycles.
      return { ...rule, memberId, memberName:member(p,memberId), commentId,
        commentCursor:waits.commentCursor(p,ticket.id) }
    }
    check(input.kind === 'ci', '不支持的等待条件。')
    check(resume?.sha, 'CI 等待需要可续接的 Git 交付。',409)
    current(resume.sha,input.sha)
    return { ...rule, sha:resume.sha }
  }

  function evaluate(p, rule) {
    const ticket = store.get(p,'ticket',rule.ticketId)
    current(ticket.version,rule.version)
    if (rule.latestId) {
      current(ticket.status,'review')
      current(ticket.assignmentId,rule.latestId)
      const resume = source(p,ticket,rule.waitActor)
      current(resume.id,rule.assignmentId)
      if (rule.kind === 'ci') {
        check(rule.sha && resume.sha === rule.sha, '交付提交已变化，请重新确认 CI。',409)
        const ready = rule.ciStatus === 'success'
        return { ready, reason:ready ? '当前提交 CI 已通过' : '等待当前提交 CI 通过' }
      }
    } else current(ticket.status,'backlog')
    if (rule.kind === 'children') {
      check(waits.childRevision(p,ticket.id) === rule.childRevision, '子工单已移出，请重新确认等待范围。',409)
      const { total, done } = waits.children(p,ticket.id)
      return { ready:total > 0 && total === done, reason:'子工单已验收 ' + done + ' / ' + total }
    }
    check(rule.kind === 'reply', '等待条件失效。',409)
    const name = member(p,rule.memberId)
    const ready = waits.hasReply(p, ticket.id, rule)
    check(ready !== null, '评论记录已变化，请重新设置等待。',409)
    return { ready, reason:(ready ? '已收到 ' : '等待 ') + name + ' 的回复' }
  }

  return { configure, evaluate, source }
}
