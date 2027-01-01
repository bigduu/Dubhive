import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uid } from 'node:crypto'
import { createServer } from '../apps/server/index.js'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { connection } from './http.js'

const post = (actor,path,data={},status) => actor.request(path,{operationId:uid(),...data},status)
const path = p => p ? 'projects/'+p.id+'/tickets' : 'workspace/tickets'
const locate = (actor,t,status) => actor.request('tickets/'+t.id+'/location',undefined,status)
const move = (actor,t,p,status,operationId=uid()) =>
  post(actor,'tickets/'+t.id+'/move',{operationId,version:t.version,projectId:p?.id ?? null},status)

async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-context-'))
  let app = createServer({home,port:0})
  const server = {get url(){return app.url}}
  const admin = connection(server), member = connection(server)
  await admin.request('setup',{name:'管理员',password:uid()})
  const login = {name:'成员',password:uid()}
  const {id} = await admin.request('users',login)
  await member.request('login',login)
  const a = await admin.request('projects',{name:'工程'})
  const b = await admin.request('projects',{name:'设计'})
  const grant = (p,role) => admin.project(p,'grants',{subjectType:'user',subjectId:id,role})
  const create = (p,input={}) => post(admin,path(p),{title:'检查界面',acceptance:'复核',...input})
  return {admin,member,id,a,b,create,grant,server,
    async restart(){await app.stop();app=createServer({home,port:0})},
    async [Symbol.asyncDispose](){await app.stop();rmSync(home,{recursive:true,force:true})}}
}

test('tickets have one workspace sequence and stable links across projects, retries and restarts',async()=>{
  await using f = await fixture()
  const {admin,member,a,b,create,id} = f
  const standalone = await create(null,{assigneeId:id,labels:['客户端']})
  const rows = await Promise.all([create(a),create(b),create(null)])
  expect([standalone,...rows].map(t=>t.number).sort()).toEqual([1,2,3,4])
  expect(standalone.projectId).toBeNull()
  const operation = uid()
  const first = await move(admin,standalone,a,200,operation)
  expect(first).toEqual({id:standalone.id,projectId:a.id,number:1,version:2})
  expect(await move(admin,standalone,a,200,operation)).toEqual(first)
  await move(admin,standalone,b,409)
  await locate(member,standalone,404)
  const original = await member.request('board?scope=workspace')
  for (const list of [original.tickets,original.activity,original.triage,original.workIndex])
    expect(list.some(row=>row.id===standalone.id || row.ticketId===standalone.id)).toBe(false)
  expect((await member.request('notifications',{action:'list'})).rows).toHaveLength(0)
  await post(member,path(null)+'/'+standalone.id+'/edit',{version:2,title:'过期操作'},404)
  const current = await admin.board(a)
  expect(current.tickets.find(t=>t.id===standalone.id)).toMatchObject({
    ...first,labels:['客户端'],assigneeId:null,assigneeName:null,attributes:{},goalId:null,status:'backlog'})
  expect(current.workIndex.filter(t=>t.id===standalone.id)).toHaveLength(1)
  expect(current.workIndex.find(t=>t.id===standalone.id).creatorId).toBe(current.user.id)
  expect(current.activity.filter(e=>e.ticketId===standalone.id).some(e=>e.body.includes('成员'))).toBe(false)
  const second = await move(admin,first,b)
  const third = await move(admin,second,null)
  await f.restart()
  expect(await locate(member,standalone)).toEqual({...third,version:4,number:1,projectId:null})
  expect((await create(b)).number).toBe(5)
})

test('moving never bypasses source ownership, destination authorization or project confidentiality',async()=>{
  await using f = await fixture()
  const {admin,member,a,b,create,grant}=f
  const own=await post(member,path(null),{title:'自己的工单'})
  await move(member,own,a,403)
  await grant(a,'viewer')
  await move(member,own,a,403)
  await grant(a,'dispatcher')
  await move(member,await create(null),a,403)
  const restricted=await move(member,own,a)
  await move(member,restricted,null,403)
  await move(member,restricted,b,403)
  await post(admin,'tickets/'+own.id+'/move',{version:2,projectId:WORKSPACE_SCOPE},400)
  await post(admin,'tickets/'+own.id+'/move',{version:2},400)
  await post(admin,path(a)+'/'+own.id+'/edit',{version:2,title:'越界',projectId:b.id},409)
  expect(await locate(member,own)).toEqual(restricted)
  await grant(a,null)
  await locate(member,own,404)
  await move(member,restricted,null,404)
})

test('both directions of dependencies, comments and execution history prevent moving',async()=>{
  await using f = await fixture()
  const {admin,a,create}=f
  const parent=await create(a)
  const child=await create(a,{parentId:parent.id})
  const before=await create(a)
  const after=await create(a,{dependencyIds:[before.id]})
  const discussion=await create(a)
  await post(admin,path(a)+'/'+discussion.id+'/comment',{version:1,body:'内部讨论'})
  const delivery=await create(a)
  const base=path(a)+'/'+delivery.id
  await post(admin,base+'/submit',{version:1,summary:'交付'})
  await post(admin,base+'/review',{version:2,decision:'rework',note:'待修正'})
  const board=await admin.board(a)
  for (const t of [parent,child,before,after,discussion,delivery]) {
    const row=board.tickets.find(r=>r.id===t.id)
    expect(row.status).toBe('backlog')
    expect(board.ticketActions[t.id].moveBlocked).toBeTruthy()
    await move(admin,row,null,409)
  }
  expect((await admin.request('board?scope=workspace')).tickets).toHaveLength(0)
})

test('a move cancels unclaimed routing and never auto-starts the destination workflow',async()=>{
  await using f = await fixture()
  const {admin,a,create}=f
  const {code}=await post(admin,'library/pair')
  const {deviceId,token}=await admin.client('register',{code,name:'工作站',workspace:'临时',harness:'ACP'})
  const {client}=connection(f.server,token)
  const poll=async()=> (await client('poll',{sharedProjects:true,sessions:true,nativeSessions:true})).job
  await poll()
  const agent=name=>post(admin,'library/bots',{name,instructions:name,deviceId,workspaceShared:true})
  const classifier=await agent('分类'),worker=await agent('处理')
  for (const bot of [classifier,worker]) await post(admin,'library/grant',{targetId:a.id,resourceId:bot.id,revision:1})
  await post(admin,path(null)+'/triage-settings',{revision:0,mode:'auto',botId:classifier.id,botRevision:1,
    targets:[{kind:'bot',id:worker.id,revision:1}]})
  const t=await create(null)
  const queued=await poll()
  expect(queued.id).toStartWith('route-')
  await move(admin,t,a)
  expect(await poll()).toBeNull()
  const board=await admin.board(a)
  expect(board.triageSettings.mode).toBe('auto')
  expect(board.routing[t.id]).toBeUndefined()
  expect(board.assignments).toEqual([])
  expect(board.ticketActions[t.id].needsTriage).toBe(true)
})

test('cross-project blockers protect both endpoints, survive revocation and cannot leak into receipts or assignments',async()=>{
  await using f=await fixture()
  const {admin,member,a,b,create,grant}=f
  const x=await create(a,{title:'受限验收'})
  await grant(a,'viewer')
  const input={title:'发布',acceptance:'交付',crossDependencyIds:[x.id]}
  await post(member,path(null),input,404)
  await grant(a,'dispatcher')
  const y=await post(member,path(null),input)
  expect(JSON.stringify(y)).not.toContain(x.id)
  const z=await create(b,{crossDependencyIds:[y.id]})
  await post(admin,path(a)+'/'+x.id+'/edit',{version:1,crossDependencyIds:[z.id]},409)
  await move(admin,x,b,409)
  await move(admin,y,a,409)
  const board=()=>member.request('board?scope=workspace')
  expect((await board()).ticketActions[y.id].crossDependencyIds).toEqual([x.id])
  await grant(a,null)
  const hidden=await board()
  expect(hidden.ticketActions[y.id].restrictedBlocker).toBe(true)
  for(const key of [x.id,x.title]) expect(JSON.stringify(hidden)).not.toContain(key)
  await post(member,path(null)+'/'+y.id+'/edit',{version:1,crossDependencyIds:[]},404)
  const submit=()=>({version:1,summary:'交付正文'})
  await post(member,path(null)+'/'+y.id+'/submit',submit(),409)
  const delivery=await post(admin,path(a)+'/'+x.id+'/submit',submit())
  await post(admin,path(a)+'/'+x.id+'/review',{version:2,assignmentId:delivery.id,decision:'accept',note:'已核对'})
  const result=await post(member,path(null)+'/'+y.id+'/submit',submit())
  expect(JSON.stringify(result)).not.toContain(x.id)
  expect(JSON.stringify(await board())).not.toContain(x.id)
})
