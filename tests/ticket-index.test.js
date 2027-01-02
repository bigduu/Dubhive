import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccess } from '../apps/server/access.js'
import { records } from '../apps/server/storage/records.js'
import { createWork } from '../apps/server/work.js'
import { createColumns } from '../apps/server/columns.js'
import { ticketIndex } from '../apps/server/storage/ticket-index.js'

function fixture() {
  const db = new Database(':memory:')
  const access = createAccess(db)
  const store = records(db)
  createWork(db, store, access, { columns:createColumns(store, access) })
  return { db, store, read:ticketIndex(db), [Symbol.dispose]() { db.close() } }
}

test('the same prepared index filters tickets, linked targets and personal flags on every read', () => {
  using f = fixture()
  const { db, store, read } = f
  db.exec(`INSERT INTO access_users(id,name,passwordHash,admin,guest) VALUES
      ('member','成员','',1,0), ('guest','访客','',0,1);
    INSERT INTO access_projects VALUES ('a','甲'), ('b','乙');
    INSERT INTO access_grants VALUES ('a','user','member','owner'), ('a','user','guest','viewer'),
      ('b','user','member','viewer')`)
  const original = store.put('b','ticket',{id:'original',version:1})
  store.put('a','ticket',{id:'copy',version:1,status:'duplicate'})
  store.put('a','ticket',{id:'task',version:1})
  store.put(WORKSPACE_SCOPE,'ticket',{id:'common',version:1})
  db.exec(`INSERT INTO ticket_duplicates VALUES ('copy','original');
    INSERT INTO ticket_blockers VALUES ('task','original'), ('task','common');
    INSERT INTO ticket_pins VALUES ('member','copy')`)

  const before = read('member')
  expect(before.get('a')[0]).toMatchObject({duplicateOf:'original',originalNumber:original.number,pinned:'copy'})
  expect(before.get('a')[1].dependencyCount).toBe(2)
  const guest = read('guest')
  expect([...guest.keys()]).toEqual(['a'])
  expect(guest.get('a')[0]).toMatchObject({duplicateOf:null,originalNumber:null,pinned:null})
  expect(guest.get('a')[1].dependencyCount).toBe(0)

  db.exec("DELETE FROM access_grants WHERE projectId='b'")
  const after = read('member')
  expect(after.has('b')).toBe(false)
  expect(after.get('a')[0]).toMatchObject({duplicateOf:null,originalNumber:null,pinned:'copy'})
  expect(after.get('a')[1].dependencyCount).toBe(1)
  db.exec("UPDATE access_users SET disabled=1 WHERE id='member'")
  expect(read('member').size).toBe(0)
})
