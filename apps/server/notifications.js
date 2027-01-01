import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, now } from './data.js'

const statuses = {
  review: 'review', returned: 'returned', handed_off: 'delivery',
  accepted: 'accepted', rework: 'rework', failed: 'failed', unknown: 'unknown',
}
const decisions = { approve: 'approved', return: 'returned' }

// Notification sequence and ticket version are independent. A comment must not
// invalidate an open edit, and a delayed receipt must not clear a newer reply.
export function createNotifications(db, store, access, rules) {
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL, project TEXT NOT NULL, ticket TEXT NOT NULL,
    source TEXT NOT NULL, kind TEXT NOT NULL, actorName TEXT, detail TEXT, target TEXT, targetId TEXT,
    createdAt TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0,
    wakeAt TEXT, UNIQUE(recipient,project,source)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS notice_ticket ON notifications(recipient,project,ticket,id);
  CREATE INDEX IF NOT EXISTS notice_list ON notifications(recipient,id);
  CREATE INDEX IF NOT EXISTS subscribers ON ticket_subscriptions(project,ticket) WHERE subscribed=1`)
  const save = db.query(`INSERT INTO notifications
    (recipient,project,ticket,source,kind,actorName,detail,target,targetId,createdAt)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(recipient,project,source) DO NOTHING`)
  const followers = db.query('SELECT actor FROM ticket_subscriptions WHERE project=? AND ticket=? AND subscribed=1')
  const creator = db.query(`SELECT json_extract(body,'$.actorId') id FROM entities WHERE project=? AND kind='activity'
    AND json_extract(body,'$.kind')='created' AND CAST(json_extract(body,'$.ticketId') AS TEXT)=? ORDER BY rowid LIMIT 1`)
  const reviewers = db.query("SELECT DISTINCT userId FROM access_effective_roles WHERE projectId=? AND role IN ('owner','reviewer')")

  store.observe((project, entity, item) => {
    const { ticketId, id } = item
    if (!ticketId) return
    let kind, actor, actorName, detail, target, source, targetId = id
    const recipients = new Map()
    const notify = (id, type = kind) => { if (id) recipients.set(id, type) }
    const watching = () => {
      for (const { actor } of followers.all(project, ticketId)) notify(actor)
    }
    const interested = () => {
      watching()
      notify(creator.get(project,ticketId)?.id)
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
        if (item.ciReview) for (const r of reviewers.all(project)) notify(r.userId)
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
        for (const r of reviewers.all(project)) notify(r.userId)
      }
    } else return

    const timestamp = now()
    for (const [recipient, type] of recipients) {
      if (recipient === actor || !access.allowed(recipient, project, 'view')) continue
      save.run(recipient, project, ticketId, source, type, actorName ?? null,
        Array.from(detail ?? '').slice(0, 180).join(''), target, targetId, timestamp)
    }
  })

  // Check effective roles on every request. An event can have been created before
  // losing either direct access or the last team grant.
  const visible = `recipient=?1 AND EXISTS(SELECT 1 FROM access_ticket_roles
    WHERE projectId=notifications.project AND userId=?1)
    AND EXISTS(SELECT 1 FROM workspace_tickets t WHERE t.id=notifications.ticket AND t.scope=notifications.project)`
  const active = 'archived=0 AND (wakeAt IS NULL OR wakeAt<=?2)'
  const current = db.query(`SELECT project,ticket,MAX(id) cursor,COUNT(*) total
    FROM notifications WHERE ${visible} AND ${active} AND unread=1 GROUP BY project,ticket`)
  const summary = db.query(`SELECT IFNULL(MAX(id),0) lastId,COUNT(*) total,
    COUNT(*) FILTER (WHERE archived=1) archived,
    COUNT(*) FILTER (WHERE wakeAt>?2 AND archived=0) snoozed
    FROM notifications WHERE ${visible}`)
  function project(board) {
    const actor = board.user.id, time = now()
    const noticeCursors = {}
    const index = new Map(board.workIndex.map(t => [t.id, t]))
    const notifications = { ...summary.get(actor, time), unread:0 }
    for (const row of current.all(actor, time)) {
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

  const groups = { inbox: active, archived:'archived=1', snoozed:'archived=0 AND wakeAt>?2' }
  const page = db.query(`SELECT id,NULLIF(project,'${WORKSPACE_SCOPE}') projectId,ticket ticketId,kind,actorName,detail,target,targetId,
    createdAt,unread,wakeAt FROM notifications WHERE ${visible} AND
    ((?3='inbox' AND ${active}) OR (?3='archived' AND archived=1) OR
     (?3='snoozed' AND archived=0 AND wakeAt>?2)) AND (?4=0 OR unread=1)
    ORDER BY COALESCE(wakeAt, createdAt) DESC, id DESC LIMIT 41 OFFSET ?5`)
  function command(user, input) {
    check(user, '请先登录。', 401)
    const { action, id, tab='inbox', offset=0 } = input
    const time = now()
    if (action === 'list') {
      check(Object.hasOwn(groups,tab) && Number.isSafeInteger(offset) && offset>=0, '请选择通知范围。')
      const rows = page.all(user.id, time, tab, Number(input.unread === true), offset)
      return { more:rows.length>40, rows:rows.slice(0,40) }
    }
    check(Number.isSafeInteger(id) && id>=0, '无效的通知编号。')
    if (action==='read-all') {
      db.query(`UPDATE notifications SET unread=0 WHERE ${visible} AND ${active} AND id<=?3`).run(user.id,time,id)
      return { ok:true }
    }
    check(db.query(`SELECT id FROM notifications WHERE ${visible} AND id=?2`).get(user.id,id), '未找到通知。', 404)
    const edits = { read:'unread=0', unread:'unread=1', archive:'archived=1,wakeAt=NULL',
      restore:'archived=0,wakeAt=NULL', wake:'archived=0,wakeAt=NULL,unread=1' }
    if (action === 'snooze') {
      const at = Date.parse(input.until)
      check(Number.isFinite(at) && at>Date.now() && at-Date.now()<=366*86400000, '请设置未来一年内的提醒时间。')
      db.query('UPDATE notifications SET archived=0, unread=1, wakeAt=? WHERE recipient=? AND id=?')
        .run(new Date(at).toISOString(), user.id, id)
    } else {
      check(Object.hasOwn(edits,action), '无效的通知操作。')
      db.query('UPDATE notifications SET '+edits[action]+' WHERE recipient=? AND id=?').run(user.id,id)
    }
    return { ok:true }
  }
  return { project, command }
}
