import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { strict as assert } from 'node:assert'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccess } from '../apps/server/access.js'
import { records } from '../apps/server/storage/records.js'
import { workspaceStore } from '../apps/server/storage/workspace.js'
import { grantStore } from '../apps/server/storage/grant.js'
import { createWorkflows } from '../apps/server/workflows.js'

function fixture() {
  const db = new Database(':memory:')
  const access = createAccess(db)
  const store = records(db)
  const resources = workspaceStore(db)
  const flows = createWorkflows(store, db, access.authorize)
  db.exec(`INSERT INTO access_projects VALUES ('a','甲'), ('b','乙');
    INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('owner','负责人','',1), ('review','验收人','',0);
    INSERT INTO access_grants VALUES ('a','user','owner','owner'), ('b','user','owner','owner'),
      ('a','user','review','reviewer');`)
  const scope = p => access.commandScope({ id:'owner', admin:true }, p)
  function bind(p) {
    const botId = p === WORKSPACE_SCOPE ? 'source' : resources.link({ target:p, actor:'owner', kind:'bot', resource:'source' })
    store.put(p, 'device', { id:'device', harness:'ACP' })
    store.put(p, 'bot', { id:botId, revision:1, deviceId:'device', workspaceShared:true })
    return botId
  }
  const step = { name:'核查', botId:bind(WORKSPACE_SCOPE), botRevision:1 }
  return { ...flows, scope, db, step, bind, grants:grantStore(db), [Symbol.dispose]() { db.close() } }
}

test('project workflow projection requires both a local agent grant and local reviewer authority', () => {
  using f = fixture()
  const a = f.bind('a'), b = f.bind('b')
  const humanStep = { name:'复核', instructions:'填写意见', memberId:'review' }
  const flow = f.command(f.scope(WORKSPACE_SCOPE), 'workflows', { operationId:'create', name:'交付',
    steps:[{ ...f.step, reviewRequired:true, humanStep }, f.step] })
  const ref = { workflowId:flow.id, workflowRevision:flow.revision }
  expect(f.resolve('a', ref).steps[0].botId).toBe(a)
  expect(f.snapshot('b').workflows).toEqual([])
  assert.throws(() => f.resolve('b', ref), { status:409 })
  f.db.exec("INSERT INTO access_grants VALUES ('b','user','review','reviewer')")
  expect(f.resolve('b', ref).steps[0].botId).toBe(b)
  f.command(f.scope('a'), 'workflows/default', { operationId:'select', revision:0, defaultId:flow.id })
  expect(f.snapshot('a').workflowSettings.defaultId).toBe(flow.id)
  f.db.exec("DELETE FROM access_grants WHERE projectId='a' AND subjectId='review'")
  expect(f.settings('a').defaultId).toBeNull()
  assert.throws(() => f.resolve('a', ref), { status:409 })
  f.db.exec("INSERT INTO access_grants VALUES ('a','user','review','reviewer')")
  expect(f.settings('a').defaultId).toBe(flow.id)
  f.grants.revoke('a', a, new Date().toISOString())
  expect(f.snapshot('a')).toMatchObject({ workflows:[], workflowSettings:{defaultId:null} })
  assert.throws(() => f.resolve('a', ref), { status:409 })
  expect(f.resolve('b', ref).steps[0].botId).toBe(b)
  expect(f.resolve(WORKSPACE_SCOPE, ref).steps[0].botId).toBe('source')
})

test('published template receipts require live project and workspace management privileges', () => {
  using f = fixture()
  const a = f.scope('a')
  const input = { operationId:'publish', name:'通用', steps:[{name:'核查'}] }
  const publish = () => f.command(a, 'workflows/templates', input)
  expect(publish()).toEqual(publish())
  f.db.exec("UPDATE access_users SET admin=0 WHERE id='owner'")
  assert.throws(publish, { status:403 })
  f.db.exec("UPDATE access_users SET admin=1 WHERE id='owner'; DELETE FROM access_grants WHERE projectId='a'")
  assert.throws(publish, { status:403 })
})
