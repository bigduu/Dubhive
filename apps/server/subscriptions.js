import { check } from './data.js'

// Only an explicit read advances this user's cursor. A missing row means unopened,
// including tickets created before this feature and tickets authored by the user.
export function personalFlags(version, row) {
  return { subscribed: !!row.subscribed, unread: (row.readVersion ?? 0) < version }
}

export function createSubscriptions(db, store, access) {
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_subscriptions (
    actor TEXT NOT NULL, project TEXT NOT NULL, ticket TEXT NOT NULL,
    subscribed INTEGER NOT NULL CHECK(subscribed IN (0,1)),
    readVersion INTEGER NOT NULL CHECK(readVersion >= 0),
    PRIMARY KEY(actor,project,ticket)
  ) STRICT`)
  // A pin belongs to the user and workspace ticket. The current scope still
  // controls access on every read and write, including after a move.
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_pins (
    actor TEXT NOT NULL, ticket TEXT NOT NULL REFERENCES workspace_tickets(id) ON DELETE CASCADE,
    PRIMARY KEY(actor,ticket)
  ) STRICT`)
  const pin = db.query('INSERT INTO ticket_pins(actor,ticket) VALUES(?,?) ON CONFLICT DO NOTHING')
  const unpin = db.query('DELETE FROM ticket_pins WHERE actor=? AND ticket=?')
  const read = db.query(`SELECT subscribed, readVersion FROM ticket_subscriptions
    WHERE actor=? AND project=? AND ticket=?`)
  const save = db.query(`INSERT INTO ticket_subscriptions(actor,project,ticket,subscribed,readVersion)
    VALUES(?,?,?,?,?) ON CONFLICT(actor,project,ticket) DO UPDATE SET
    subscribed=excluded.subscribed, readVersion=excluded.readVersion`)

  return function subscription(user, projectId, ticketId, action, input) {
    check(user, '请先登录。', 401)
    check(access.allowed(user.id, projectId, 'view'), '未找到项目', 404)
    const { version } = store.get(projectId, 'ticket', ticketId)
    if (action === 'pin') {
      check(!user.guest, '访客只能查看项目内容。', 403)
      check(typeof input.pinned === 'boolean' && Object.keys(input).every(k => k === 'pinned' || k === 'operationId'),
        '请选择是否固定工单。')
      const statement = input.pinned ? pin : unpin
      statement.run(user.id, ticketId)
      return { pinned: input.pinned }
    }
    const key = [user.id, projectId, ticketId]
    const row = read.get(...key) ?? { subscribed: 0, readVersion: 0 }
    const field = action === 'follow' ? 'subscribed' : 'version'
    check(Object.keys(input).every(k => k === field || k === 'operationId' ||
      (action === 'read' && k === 'noticeCursor')), '请只提交当前工单的个人状态。')
    if (action === 'follow') {
      check(typeof input.subscribed === 'boolean', '请选择是否订阅。')
      if (row.subscribed === Number(input.subscribed)) return personalFlags(version, row)
      row.subscribed = Number(input.subscribed)
    } else {
      check(Number.isSafeInteger(input.version) && input.version > 0, '请提供已读的工单版本。')
      check(input.version <= version, '工单版本无效，请刷新后重试。', 409)
      if (input.noticeCursor != null) {
        check(Number.isSafeInteger(input.noticeCursor) && input.noticeCursor > 0, '通知游标无效。')
        db.query(`UPDATE notifications SET unread=0 WHERE recipient=? AND project=? AND ticket=?
          AND id<=? AND archived=0 AND (wakeAt IS NULL OR wakeAt<=?)`)
          .run(...key, input.noticeCursor, new Date().toISOString())
      }
      if (input.version <= row.readVersion) return personalFlags(version, row)
      row.readVersion = input.version
    }
    save.run(...key, row.subscribed, row.readVersion)
    return personalFlags(version, row)
  }
}
