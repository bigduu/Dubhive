import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createDispatch } from '../apps/server/dispatch.js'
import { records } from '../apps/server/storage/records.js'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'

test('a native turn rechecks the original workspace actor, live dispatch role and thread binding', () => {
  using db = new Database(':memory:')
  const store = records(db)
  const p = WORKSPACE_SCOPE
  const members = new Set(['author','colleague'])
  const dispatch = createDispatch(db,store,{
    allowed:(actor,scope,role)=>scope===p && role==='dispatch' && members.has(actor),
    resolveWorkflow:()=>null,
  })
  store.put(p,'device',{id:'device',harness:'local'})
  store.put(p,'bot',{id:'agent',deviceId:'device',revision:1,workspaceShared:true})
  const ticket = store.put(p,'ticket',{id:'task',version:1,status:'backlog',title:'Task'})
  const ref = {botId:'agent',botRevision:1}
  const initial = dispatch.start(p,ticket,ref,'author')
  const latest = {...initial,status:'review',summary:'done',nativeSessions:true,
    sessionId:'private',sessionMode:'new',resumable:true}
  const review = {...store.get(p,'ticket',ticket.id),status:'review'}
  const resume = (actor,assignment=latest) => dispatch.continuation(p,review,assignment,null,actor)
  expect(resume('author')?.source.id).toBe(initial.id)
  expect(resume('colleague')).toBeNull()
  expect(resume('author',{...latest,thread:{...latest.thread,ticketId:'other'}})).toBeNull()
  expect(resume('author',{...latest,thread:{...latest.thread,runId:'other'}})).toBeNull()
  members.delete('author')
  expect(resume('author')).toBeNull()
  expect(()=>dispatch.targets(p,ref,'author')).toThrow(expect.objectContaining({status:403}))
  expect(()=>dispatch.targets('project',ref,'colleague')).toThrow(expect.objectContaining({status:403}))
})
