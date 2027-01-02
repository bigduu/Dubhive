import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, now } from './data.js'
import { notificationStore } from './storage/notification.js'

const statuses = {
  review: 'review', returned: 'returned', handed_off: 'delivery',
  accepted: 'accepted', rework: 'rework', failed: 'failed', unknown: 'unknown',
}
const decisions = { approve: 'approved', return: 'returned' }

// Notification sequence and ticket version are independent. A comment must not
// invalidate an open edit, and a delayed receipt must not clear a newer reply.
export function createNotifications(db, store, access, rules) {
  const inbox = notificationStore(db)

  store.observe((project, entity, item) => {
    const { ticketId, id } = item
    if (!ticketId) return
    let kind, actor, actorName, detail, target, source, targetId = id
    const recipients = new Map()
    const notify = (id, type = kind) => { if (id) recipients.set(id, type) }
    const watching = () => {
      for (const { actor } of inbox.followers(project, ticketId)) notify(actor)
    }
    const interested = () => {
      watching()
      notify(inbox.creator(project,ticketId))
      notify(store.get(project,'ticket',ticketId).assigneeId)
    }
    if (entity === 'activity') {
      actor = item.actorId
      actorName = item.actorName
      source = 'activity/' + id
      target = 'activity'
      if (item.kind === 'comment') {
        kind = 'comment'
        detail = item.body
        watching()
        notify(store.get(project,'ticket',ticketId).assigneeId)
        if (item.replyTo) notify(store.get(project,'activity',item.replyTo).actorId, 'reply')
        for (const user of item.mentions ?? []) notify(user.id, 'mention')
      } else if (item.kind === 'automation') {
        kind = item.attention ? 'attention' : 'automation'
        detail = item.body
        interested()
        notify(item.requester)
        if (item.ciReview) for (const r of inbox.reviewers(project)) notify(r.userId)
      } else if (item.kind === 'edited' || item.assignedTo) {
        kind = 'edited'
        detail = item.body
        watching()
        notify(item.removedFrom,'removed')
        notify(item.assignedTo,'assigned')
      } else return
    } else if (entity === 'artifact') {
      kind = 'attachment'
      actor = item.actorId
      actorName = item.actorName
      detail = item.name + ' · v' + item.revision
      target = 'artifact'
      source = 'artifact/' + id
      interested()
    } else if (entity === 'assignment') {
      kind = item.pendingReview ? 'gate' : decisions[item.decision] ?? statuses[item.status]
      if (!kind || (kind === 'review' && rules.gated(project,ticketId,item.workflow?.runId))) return
      source = 'run/' + id + '/' + kind
      target = 'assignment'
      actor = item.reviewerId || item.submitterId
      actorName = item.reviewer || item.botName || 'DubHive'
      const currentStep = item.workflow?.steps?.[item.workflow.index]
      const handler = item.pendingReview && currentStep?.humanStep
      const step = handler ? handler.name + ' · ' + handler.memberName : currentStep?.name
      const report = item.git?.check
      detail = ['第 ' + item.generation + ' 轮', step, report && ('测试退出码 ' + report.exitCode),
        item.decision && item.note].filter(Boolean).join(' · ')
      if (!item.decision && (kind === 'delivery' || kind === 'returned')) {
        target = 'artifact'
        targetId = (report ? 'check-' : 'delivery-') + id
      }
      interested()
      notify(item.actor)
      notify(item.submitterId)
      if (handler && !item.handoffStopped && !item.authorityLost) notify(handler.memberId)
      else if (['gate', 'review', 'returned', 'unknown', 'failed'].includes(kind)) {
        for (const r of inbox.reviewers(project)) notify(r.userId)
      }
    } else return

    const timestamp = now()
    for (const [recipient, type] of recipients) {
      if (recipient === actor || !access.allowed(recipient, project, 'view')) continue
      inbox.publish(project, ticketId, { recipient, source, kind:type, actorName, target, targetId,
        detail:Array.from(detail ?? '').slice(0, 180).join(''), createdAt:timestamp })
    }
  })

  function project(board) {
    const actor = board.user.id, time = now()
    const noticeCursors = {}
    const index = new Map(board.workIndex.map(t => [t.id, t]))
    const notifications = { ...inbox.summary(actor, time), unread:0 }
    for (const row of inbox.unread(actor, time)) {
      const item = index.get(row.ticket)
      if (!item || (item.projectId ?? WORKSPACE_SCOPE) !== row.project) continue
      item.unread = true
      notifications.unread += row.total
      if (row.project === board.projectId) {
        board.ticketActions[row.ticket].unread = true
        noticeCursors[row.ticket] = row.cursor
      }
    }
    return { ...board, notifications, noticeCursors }
  }

  function command(user, input) {
    check(user, '请先登录。', 401)
    const { action, id, tab='inbox', offset=0 } = input
    const time = now()
    if (action === 'list') {
      check(['inbox','archived','snoozed'].includes(tab) && Number.isSafeInteger(offset) && offset>=0, '请选择通知范围。')
      const rows = inbox.list(user.id, time, tab, input.unread === true, offset)
      return { more:rows.length>40, rows:rows.slice(0,40) }
    }
    check(Number.isSafeInteger(id) && id>=0, '无效的通知编号。')
    if (action==='read-all') {
      inbox.readAll(user.id, time, id)
      return { ok:true }
    }
    check(inbox.contains(user.id, id), '未找到通知。', 404)
    if (action === 'snooze') {
      const at = Date.parse(input.until)
      check(Number.isFinite(at) && at>Date.now() && at-Date.now()<=366*86400000, '请设置未来一年内的提醒时间。')
      inbox.snooze(user.id, id, new Date(at).toISOString())
    } else {
      check(inbox.edit(user.id, id, action), '无效的通知操作。')
    }
    return { ok:true }
  }
  return { project, command }
}
