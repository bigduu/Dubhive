import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { dirname, resolve, sep } from 'node:path'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccessStore } from '../apps/server/storage/access.js'
import { automationStore } from '../apps/server/storage/automation.js'
import { chatStore } from '../apps/server/storage/chat.js'
import { connectionStore } from '../apps/server/storage/connection.js'
import { records } from '../apps/server/storage/records.js'
import { workspaceStore } from '../apps/server/storage/workspace.js'
import { ticketLinks } from '../apps/server/storage/ticket-index.js'
import { usageIndex } from '../apps/server/statistics.js'

test('only storage talks to SQLite and its server dependencies point inward', async () => {
  const server = resolve(import.meta.dir, '../apps/server')
  const storage = resolve(server, 'storage') + sep
  const scanner = new Bun.Transpiler({loader:'js'})
  const violations = []
  for (const file of new Bun.Glob('**/*.js').scanSync({cwd:server, absolute:true})) {
    const source = await Bun.file(file).text()
    const inside = file.startsWith(storage)
    if (!inside && /\bdb\??\.(query|prepare|exec|run)\s*\(/.test(source)) violations.push(file)
    for (const {path} of scanner.scanImports(source)) {
      if (!inside && path === 'bun:sqlite') violations.push(file)
      if (!inside || !path.startsWith('.')) continue
      const target = resolve(dirname(file), path)
      if (target.startsWith(server + sep) && !target.startsWith(storage) && target !== resolve(server, 'data.js'))
        violations.push([file, path])
    }
  }
  expect(violations).toEqual([])
})

function database() {
  const db = new Database(':memory:')
  createAccessStore(db)
  return { db, store:records(db), resources:workspaceStore(db), [Symbol.dispose]() { db.close() } }
}

test('private chat turns require the same actor, scope and conversation', () => {
  using fixture = database()
  const { db, store } = fixture
  const chats = chatStore(db)
  for (const scope of [WORKSPACE_SCOPE, 'project']) {
    for (const actor of ['alice', 'bob']) {
      for (const chatId of ['one', 'two']) {
        const id = actor + '-' + chatId
        store.put(scope, 'chat-turn', {id, actor, chatId, message:scope + id})
      }
    }
  }
  expect(chats.turns('project','alice','one').map(t => t.message)).toEqual(['projectalice-one'])
  expect(chats.turns(WORKSPACE_SCOPE,'bob','two').map(t => t.message)).toEqual([WORKSPACE_SCOPE+'bob-two'])
})

test('chat aliases resolve per project and disappear on loss of dispatch permission', () => {
  using fixture = database()
  const { db, resources } = fixture
  const chats = chatStore(db)
  db.exec(`INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('u','User','',1);
    INSERT INTO access_projects VALUES ('a','A'), ('b','B');
    INSERT INTO access_grants VALUES ('a','user','u','dispatcher'), ('b','user','u','viewer')`)
  for (const target of ['a','b']) {
    resources.save('bot','u',{id:target})
    resources.link({target,actor:'u',kind:'bot',direct:true,resource:'local',resourceId:target})
  }
  const aliases = () => [...chats.aliases('u')].map(([scope,bots]) => [scope,bots.get('local')])
  expect(aliases()).toEqual([['a','a']])
  db.exec("UPDATE access_grants SET role='dispatcher' WHERE projectId='b'")
  expect(aliases().sort()).toEqual([['a','a'],['b','b']])
  db.exec("DELETE FROM access_grants WHERE projectId='a'")
  expect(aliases()).toEqual([['b','b']])
})

test('navigation adds only visible run links beyond the eight most recent tickets', () => {
  using fixture = database()
  const {db,store} = fixture
  db.exec(`INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('actor','Reader','',1);
    INSERT INTO access_projects VALUES ('p','Restricted');
    INSERT INTO access_grants VALUES ('p','user','actor','viewer')`)
  const links = ticketLinks(db)
  store.put('p','ticket',{id:'old',title:'Restricted',updatedAt:'2025-01-01'})
  for (let i=1; i<=9; i++) store.put(WORKSPACE_SCOPE,'ticket',{id:String(i),title:String(i),updatedAt:'2026-01-0'+i})
  const runs = [{ticketId:'old'},{ticketId:'old'},{ticketId:'8'}]
  expect(links('actor').map(t=>t.id)).toEqual(['9','8','7','6','5','4','3','2'])
  expect(links('actor',runs).map(t=>t.id)).toEqual(['9','8','7','6','5','4','3','2','old'])
  db.exec("DELETE FROM access_grants WHERE projectId='p'")
  expect(links('actor',runs)).toEqual(links('actor'))
})

test('usage follows live grants and excludes a stale assignment in a different ticket scope', () => {
  using fixture = database()
  const { db, store } = fixture
  const usage = usageIndex(db)
  db.exec(`INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('admin','Admin','',1);
    INSERT INTO access_projects VALUES ('p','Project');
    INSERT INTO access_grants VALUES ('p','user','admin','viewer')`)
  for (const [scope, ticketId] of [[WORKSPACE_SCOPE,'common'], ['p','private']]) {
    store.put(scope, 'ticket', {id:ticketId, version:1})
    store.put(scope, 'assignment', {id:ticketId, ticketId, botId:'agent', startedAt:new Date().toISOString()})
  }
  store.put(WORKSPACE_SCOPE, 'assignment', {id:'stale',ticketId:'private',botId:'agent',startedAt:new Date().toISOString()})
  const visible = () => usage('admin').map(row => row.ticketId).sort()
  expect(visible()).toEqual(['common','private'])
  db.exec("DELETE FROM access_grants WHERE projectId='p'")
  expect(visible()).toEqual(['common'])
  db.exec("UPDATE access_users SET disabled=1 WHERE id='admin'")
  expect(visible()).toEqual([])
})

test('automation and connection writes cannot replace another project’s existing binding', () => {
  using fixture = database()
  const { db } = fixture
  const rules = automationStore(db)
  const connections = connectionStore(db)
  const rule = {id:'rule', revision:0}
  rules.save('a', rule)
  const token = rules.rotate('a', rule)
  const missing = expect.objectContaining({status:404})
  expect(() => rules.save('b', rule)).toThrow(missing)
  expect(() => rules.revoke('b', rule)).toThrow(missing)
  expect(() => rules.rotate('b', rule)).toThrow(missing)
  expect(rules.lookup(rule.id, 'Bearer '+token)).toEqual({project:'a', rule})
  connections.save('a', {id:'link', name:'A'}, 'first')
  expect(() => connections.save('b', {id:'link', name:'B'}, 'second')).toThrow(missing)
  expect(connections.get('a','link').name).toBe('A')
  expect(connections.authenticate('link','second')).toBeFalsy()
})
