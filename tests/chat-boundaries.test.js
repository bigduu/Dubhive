import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { strict as assert } from 'node:assert'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccess } from '../apps/server/access.js'
import { bindSession, threadFor } from '../apps/server/threads.js'
import { createChats } from '../apps/server/chats.js'
import { workspaceStore } from '../apps/server/storage/workspace.js'
import { records } from '../apps/server/storage/records.js'

function fixture() {
  const db = new Database(':memory:')
  const access = createAccess(db)
  const store = records(db)
  workspaceStore(db)
  const chats = createChats(db, store, access, { collaboration:{} })
  db.exec(`INSERT INTO access_projects VALUES ('p','项目');
    INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('u','成员','',0), ('owner','作者','',0);
    INSERT INTO access_grants VALUES ('p','user','u','owner');`)
  const user = { id:'u', name:'成员' }
  const bot = { id:'bot', name:'助手', revision:1, ownerId:'owner', deviceId:'host' }
  const shared = { ...bot, workspaceShared:false, allowChat:true, chatRevision:1 }
  store.put(WORKSPACE_SCOPE, 'bot', shared)
  store.put('p', 'bot', bot)
  for (const scope of [WORKSPACE_SCOPE, 'p']) store.put(scope, 'device', {id:'host', harness:'ACP'})
  const workspace = access.commandScope(user, WORKSPACE_SCOPE)
  const project = access.commandScope(user, 'p')
  const send = (scope, data) => chats.command(scope, 'chats/send', {
    operationId:'send', botId:bot.id, botRevision:1, message:'私有消息', ...data,
  })
  return { db, store, chats, shared, workspace, project, send, [Symbol.dispose]() { db.close() } }
}

test('chat reads and retries require current grants in the original scope; design also needs delegated management', () => {
  using f = fixture()
  const { project, workspace, chats, send } = f
  const personal = send(workspace)
  const chat = send(project)
  expect(chat.id).not.toBe(personal.id)
  assert.throws(() => send(project, { operationId:'other', projectId:null }), { status:409 })
  const delegated = { ...project, permissions:['dispatch'] }
  assert.throws(() => chats.command(delegated, 'chats/design', {operationId:'draft', deviceId:'host'}), {status:403})
  f.db.exec("DELETE FROM access_grants WHERE projectId='p'")
  assert.throws(() => send(project), { status:403 })
  assert.throws(() => chats.command(project, 'chats/' + chat.id + '/read', {}), { status:403 })
  expect(send(workspace)).toEqual(personal)
  f.db.exec("UPDATE access_users SET disabled=1 WHERE id='u'")
  assert.throws(() => send(workspace), { status:403 })
})

test('renewed workspace chat consent retires queued turns without affecting project grants', () => {
  using f = fixture()
  const { store, shared, workspace, project, chats, send } = f
  send(workspace)
  send(project)
  store.put(WORKSPACE_SCOPE, 'bot', { ...shared, chatRevision:2 })
  chats.recheck()
  const [retired] = store.all(WORKSPACE_SCOPE, 'chat-turn')
  expect(retired.status).toBe('failed')
  expect(retired.prompt).toBeUndefined()
  expect(store.all('p', 'chat-turn')[0].status).toBe('queued')
  const next = send(workspace, {operationId:'new'})
  expect(store.get(WORKSPACE_SCOPE, 'chat', next.id).chatRevision).toBe(2)
})

test('a native chat receipt belongs to the original actor, conversation and consent revision', () => {
  using f = fixture()
  f.send(f.workspace)
  const p = WORKSPACE_SCOPE
  const [turn] = f.store.all(p, 'chat-turn')
  const previous = { ...turn, sessionMode:'new', resumable:true, sessionId:'native', summary:'交付', status:'completed' }
  f.store.put(p, 'chat-turn', previous)
  const next = { ...turn, id:'chat-next', generation:2 }
  next.thread = threadFor(next, previous)
  const receipt = { sessionId:'native', sessionMode:'loaded', resumable:true }
  const bind = patch => bindSession(f.store, p, { ...next, ...patch }, receipt, 'chat-turn')
  for (const patch of [{actor:'owner'}, {chatId:'other'}, {chatRevision:2}]) {
    assert.throws(() => bind(patch), {status:409})
  }
  expect(f.store.all(p, 'chat-turn')).toHaveLength(1)
  bind({})
  expect(f.store.get(p, 'chat-turn', next.id)).toMatchObject(receipt)
})
