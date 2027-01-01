import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-duplicate-'))
  const app = createServer({ home, port: 0 })
  return {
    url: app.url,
    async [Symbol.asyncDispose]() {
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

const credentials = name => ({ name, password: 'work-index-test' })
const op = data => ({operationId:crypto.randomUUID(), ...data})
const post = (actor,path,data,status) => actor.request('workspace/tickets'+path,op(data),status)
const read = actor => actor.request('board?scope=workspace')
const change = (actor,t,tgt,status) => post(actor,'/'+t.id+'/duplicate',{
  version:t.version,targetId:tgt?.id ?? null,targetVersion:tgt?.version
},status)

test('one-level duplicate cancels processing without completing work; undo restores the inbox',async()=>{
  await using server=workspace()
  const a=connection(server)
  await a.request('setup',credentials('owner'))
  const create=(title,extra={})=>post(a,'',{title,acceptance:'通过测试',...extra})
  const [copy,original,other]=await Promise.all(['复制','原工单','其他'].map(s=>create(s)))
  await change(a,copy,copy,400)
  await change(a,copy,{...original,version:0},409)
  const closed=await change(a,copy,original)
  expect(closed.status).toBe('duplicate')
  expect(closed.duplicateOf).toBeUndefined()
  const data=await read(a)
  expect(data.ticketActions[copy.id]).toMatchObject({duplicateOf:original.id,canEdit:false,canSubmit:false})
  expect(data.triage.map(r=>r.id)).not.toContain(copy.id)
  await change(a,other,closed,409)
  await change(a,original,other,409)
  await change(a,copy,null,409)
  for (const action of ['edit','dispatch','submit','triage','continue','routing']) {
    await post(a,'/'+closed.id+'/'+action,{version:closed.version,summary:'说明'},409)
  }
  await post(a,'',{title:'子单',parentId:closed.id},409)
  await post(a,'',{title:'依赖项',dependencyIds:[closed.id]},404)
  const restored=await change(a,closed,null)
  expect(restored.status).toBe('backlog')
  expect((await read(a)).triage.map(t=>t.id)).toContain(copy.id)
  await create('依赖项',{dependencyIds:[restored.id]})
  await change(a,restored,other,409)
  await post(a,'/'+other.id+'/submit',{summary:'说明',version:other.version})
  await change(a,{...other,version:other.version+1},original,409)
})

test('cross-project duplicates are resolved with the current reader grants, even on revocation',async()=>{
  await using server=workspace()
  const owner=connection(server),peer=connection(server)
  await owner.request('setup',credentials('owner'))
  const {id}=await owner.request('users',credentials('peer'))
  await peer.request('login',credentials('peer'))
  const project=await owner.request('projects',{name:'受限的资料库'})
  const grant=role=>owner.project(project,'grants',{subjectType:'user',subjectId:id,role})
  const original=await owner.project(project,'tickets',op({title:'私有项目原单'}))
  const copy=await post(peer,'',{title:'公开重复单'})
  await change(peer,copy,original,404)
  await grant('viewer')
  await change(peer,copy,original,404)
  await grant('dispatcher')
  const closed=await change(peer,copy,original)
  expect((await read(peer)).ticketActions[copy.id].duplicateOf).toBe(original.id)
  await grant(null)
  const data=await read(peer)
  expect(data.ticketActions[copy.id].originalNumber).toBeUndefined()
  for (const text of [original.id,original.title,project.name]) expect(JSON.stringify(data)).not.toContain(text)
  expect((await owner.board(project)).workIndex.find(t=>t.id===copy.id).duplicateOf).toBe(original.id)
  await change(peer,closed,null)
  const item=await owner.project(project,'tickets',op({title:'项目重复项'}))
  await owner.project(project,'tickets/'+item.id+'/duplicate',op({targetId:original.id,targetVersion:original.version,version:item.version}))
  expect((await owner.board(project)).stats[project.id].total).toBe(1)
})
