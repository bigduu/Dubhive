import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { strict as assert } from 'node:assert'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccess } from '../apps/server/access.js'
import { createColumns } from '../apps/server/columns.js'
import { records } from '../apps/server/storage/records.js'
import { createWork } from '../apps/server/work.js'

function fixture() {
  const db = new Database(':memory:')
  const access = createAccess(db)
  const store = records(db)
  const work = createWork(db, store, access, { columns:createColumns(store, access) })
  db.exec(`INSERT INTO access_projects VALUES ('p','项目'), ('q','其他项目');
    INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('u','成员','',0);
    INSERT INTO access_grants VALUES ('p','user','u','owner'), ('q','user','u','dispatcher');`)
  const user = { id:'u', name:'成员' }
  const scope = projectId => ({ projectId, user, permissions:access.scopePermissions(user,projectId), manualIntake:true })
  return { db, store, work, scope, [Symbol.dispose]() { db.close() } }
}

test('work commands share receipts across callers but never across workspace and project contexts', () => {
  using f = fixture()
  const { work, scope } = f
  const input = { operationId:'create', title:'新工单' }
  const workspace = work.createTicket(scope(WORKSPACE_SCOPE), input)
  const project = work.chats.createTicket(scope('p'), input)
  const other = work.automation.createTicket(scope('q'), input)
  expect(new Set([workspace.id, project.id, other.id]).size).toBe(3)
  expect(work.command(scope('p'), 'tickets', input)).toEqual(project)
  const edit = { operationId:'edit', title:'更新标题', version:1 }
  assert.throws(() => work.editTicket(scope('p'), workspace.id, edit), { status:404 })
  assert.throws(() => work.editTicket(scope('p'), project.id, { ...edit, projectId:'q' }), { status:409 })
  const updated = work.order.editTicket(scope('p'), project.id, edit)
  expect(updated.version).toBe(2)
  expect(work.command(scope('p'), 'tickets/' + project.id + '/edit', edit)).toEqual(updated)
  expect(f.store.get('q', 'ticket', other.id).title).toBe(input.title)
})

test('current authority is required before replaying a successful command with a cached scope', () => {
  using f = fixture()
  const project = f.scope('p'), workspace = f.scope(WORKSPACE_SCOPE)
  const input = { operationId:'create', title:'新工单' }
  f.work.createTicket(project, input)
  const ticket = f.work.createTicket(workspace, input)
  f.db.exec("DELETE FROM access_grants WHERE projectId='p'")
  assert.throws(() => f.work.automation.createTicket(project, input), { status:403 })
  expect(f.work.createTicket(workspace, input)).toEqual(ticket)
  f.db.exec("UPDATE access_users SET disabled=1 WHERE id='u'")
  assert.throws(() => f.work.chats.createTicket(workspace, input), { status:403 })
})

test('a delegated dispatch scope cannot manage intake and an old owner cannot replay a settings change', () => {
  using f = fixture()
  const owner = f.scope('p')
  const delegated = { ...owner, permissions:['dispatch'] }
  const settings = { operationId:'configure', mode:'off', revision:0 }
  const configure = scope => f.work.command(scope, 'tickets/triage-settings', settings)
  assert.throws(() => configure(delegated), { status:403 })
  assert.throws(() => f.work.command(delegated, 'tickets/intake', { operationId:'pause', paused:true }), { status:403 })
  expect(configure(owner).mode).toBe('off')
  f.db.exec("UPDATE access_grants SET role='dispatcher' WHERE projectId='p'")
  assert.throws(() => configure(owner), { status:403 })
  expect(f.work.createTicket(owner, { operationId:'create', title:'仍可派工' }).status).toBe('backlog')
})
