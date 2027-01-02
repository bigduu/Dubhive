import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createAccess } from '../apps/server/access.js'
import { records } from '../apps/server/storage/records.js'
import { notificationStore, subscriptionStore } from '../apps/server/storage/notification.js'
import { waitStore } from '../apps/server/storage/wait.js'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'

test('notice edits and receipts respect live membership and ticket location', () => {
  const db = new Database(':memory:')
  createAccess(db)
  const store = records(db)
  const subscriptions = subscriptionStore(db)
  const inbox = notificationStore(db)
  db.exec(`INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('m','member','',0);
    INSERT INTO access_projects VALUES ('a','private');
    INSERT INTO access_grants VALUES ('a','user','m','viewer')`)
  const ticket = store.put('a','ticket',{id:'t',version:1})
  const now = new Date().toISOString()
  inbox.publish('a',ticket.id,{recipient:'m',source:'event',kind:'comment',createdAt:now,
    detail:'private',target:'activity',targetId:'event'})
  const [notice] = inbox.list('m',now,'inbox',false,0)
  db.exec("DELETE FROM access_grants WHERE projectId='a'")
  inbox.snooze('m',notice.id,'2099-01-01')
  inbox.edit('m',notice.id,'archive')
  subscriptions.readThrough('m','a',ticket.id,notice.id,now)
  db.exec("INSERT INTO access_grants VALUES ('a','user','m','viewer')")
  expect(inbox.list('m',now,'inbox',true,0)).toEqual([notice])

  store.moveTicket('a',WORKSPACE_SCOPE,{...ticket,projectId:null,version:2})
  expect(inbox.contains('m',notice.id)).toBe(false)
  expect(inbox.summary('m',now).total).toBe(0)
  db.close()
})

test('a reply cursor must refer to a comment on the same ticket in the same scope', () => {
  using db = new Database(':memory:')
  const store = records(db)
  const waits = waitStore(db)
  const rule = { commentCursor:'first', memberId:'m', commentId:null }
  const comment = {kind:'comment',actorId:'m',ticketId:'t'}
  store.put('a','activity',{...comment,id:'first'})
  store.put('a','activity',{...comment,id:'second',ticketId:'other'})
  expect(waits.hasReply('a','other',rule)).toBeNull()
  expect(waits.hasReply(WORKSPACE_SCOPE,'t',rule)).toBeNull()
  expect(waits.hasReply('a','t',rule)).toBe(false)
  store.put('a','activity',{...comment,id:'third'})
  expect(waits.hasReply('a','t',rule)).toBe(true)
})
