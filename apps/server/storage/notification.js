import { WORKSPACE_SCOPE } from '../../../packages/resource-wire.js'

// Check effective roles on every request. An event can have been created before
// losing either direct access or the last team grant.
const visible = `recipient=?1 AND EXISTS(SELECT 1 FROM access_ticket_roles
  WHERE projectId=notifications.project AND userId=?1)
  AND EXISTS(SELECT 1 FROM workspace_tickets t WHERE t.id=notifications.ticket AND t.scope=notifications.project)`
const active = 'archived=0 AND (wakeAt IS NULL OR wakeAt<=?2)'

export function subscriptionStore(db) {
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
  return {
    setPinned: (actor, ticket, pinned) => (pinned ? pin : unpin).run(actor, ticket),
    flags: (actor, scope, ticket) => read.get(actor, scope, ticket) ?? { subscribed:0, readVersion:0 },
    save: (actor, scope, ticket, row) => save.run(actor, scope, ticket, row.subscribed, row.readVersion),
    readThrough(actor, scope, ticket, cursor, time) {
      db.query(`UPDATE notifications SET unread=0 WHERE ${visible} AND ${active}
        AND project=?3 AND ticket=?4 AND id<=?5`).run(actor, time, scope, ticket, cursor)
    },
  }
}

export function notificationStore(db) {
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

  const current = db.query(`SELECT project,ticket,MAX(id) cursor,COUNT(*) total
    FROM notifications WHERE ${visible} AND ${active} AND unread=1 GROUP BY project,ticket`)
  const summary = db.query(`SELECT IFNULL(MAX(id),0) lastId,COUNT(*) total,
    COUNT(*) FILTER (WHERE archived=1) archived,
    COUNT(*) FILTER (WHERE wakeAt>?2 AND archived=0) snoozed
    FROM notifications WHERE ${visible}`)
  const page = db.query(`SELECT id,NULLIF(project,'${WORKSPACE_SCOPE}') projectId,ticket ticketId,kind,actorName,detail,target,targetId,
    createdAt,unread,wakeAt FROM notifications WHERE ${visible} AND
    ((?3='inbox' AND ${active}) OR (?3='archived' AND archived=1) OR
     (?3='snoozed' AND archived=0 AND wakeAt>?2)) AND (?4=0 OR unread=1)
    ORDER BY COALESCE(wakeAt, createdAt) DESC, id DESC LIMIT 41 OFFSET ?5`)
  const edits = { read:'unread=0', unread:'unread=1', archive:'archived=1,wakeAt=NULL',
    restore:'archived=0,wakeAt=NULL', wake:'archived=0,wakeAt=NULL,unread=1' }
  return {
    followers: (scope, ticket) => followers.all(scope, ticket),
    creator: (scope, ticket) => creator.get(scope, ticket)?.id,
    reviewers: scope => reviewers.all(scope),
    publish(scope, ticket, notice) {
      const { recipient, source, kind, actorName, detail, target, targetId, createdAt } = notice
      save.run(recipient, scope, ticket, source, kind, actorName ?? null, detail, target, targetId, createdAt)
    },
    summary: (actor, time) => summary.get(actor, time),
    unread: (actor, time) => current.all(actor, time),
    list: (actor, time, tab, unread, offset) => page.all(actor, time, tab, Number(unread), offset),
    contains: (actor, id) => !!db.query(`SELECT id FROM notifications WHERE ${visible} AND id=?2`).get(actor, id),
    readAll(actor, time, cursor) {
      db.query(`UPDATE notifications SET unread=0 WHERE ${visible} AND ${active} AND id<=?3`).run(actor, time, cursor)
    },
    snooze(actor, id, until) {
      db.query(`UPDATE notifications SET archived=0, unread=1, wakeAt=?3 WHERE ${visible} AND id=?2`).run(actor, id, until)
    },
    edit(actor, id, action) {
      if (!Object.hasOwn(edits, action)) return false
      db.query(`UPDATE notifications SET ${edits[action]} WHERE ${visible} AND id=?2`).run(actor, id)
      return true
    },
  }
}
