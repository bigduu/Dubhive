import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const credentials=name=>({name,password:'workspace-members-test'})
async function hub() {
  const home=mkdtempSync(join(tmpdir(),'dubhive-hub-'))
  const server=createServer({home,port:0})
  const admin=connection(server), member=connection(server), guest=connection(server)
  const owner=await admin.request('setup',credentials('甲'))
  const person=await admin.request('users',credentials('乙'))
  const project=await admin.request('projects',{name:'独立开发'})
  const visitor=await admin.request('users',{...credentials('访客'),guest:true,projectId:project.id})
  await member.request('login',credentials('乙'))
  await guest.request('login',credentials('访客'))
  return {admin,member,guest,owner,person,visitor,project,async [Symbol.asyncDispose](){
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}

test('preferences follow the active account across scopes, without modifying other users or project permissions', async()=>{
  await using f=await hub()
  const {admin,member,guest,project,person}=f
  const current=await admin.board()
  const change=(actor,userId,key,value,revision=0,status=200)=>
    actor.request('account/preferences',{userId,key,value,revision},status)
  await change(admin,person.id,'theme','light',0,403)
  await change(member,person.id,'theme','light')
  await change(member,person.id,'density','compact',0,409)
  await change(member,person.id,'density','compact',1)
  await change(guest,(await guest.board()).user.id,'ticketOpen','preview')
  const fromProject=await guest.board(project)
  expect(fromProject.preferences.ticketOpen).toBe('preview')
  expect(fromProject.permissions).toEqual(['view'])
  const fromSpace=await member.request('board?scope=workspace')
  expect(fromSpace.preferences).toMatchObject({theme:'light',density:'compact',ticketOpen:'page'})
  expect((await admin.board()).preferences).toEqual(current.preferences)
  expect(current.users.some(u=>'preferences' in u)).toBe(false)
  const keys=current.preferences.shortcuts
  for (const invalid of [{}, {...keys,search:keys.compose}, {...keys,search:'J'}, {...keys,rail:'Mod+V'}, {...keys,compose:'Script'}])
    await change(member,person.id,'shortcuts',invalid,2,400)
  await change(member,person.id,'admin',true,2,400)
  await change(member,person.id,'theme','red',2,400)
  await change(member,person.id,'shortcuts',{...keys,compose:'',search:'Shift+F'},2)
  await member.request('logout',{})
  await member.request('login',credentials('乙'))
  expect((await member.board()).preferences.shortcuts.search).toBe('Shift+F')
})

test('ticket layout is personal, ordered and cannot hide mandatory scope information', async()=>{
  await using f = await hub()
  const {member,person,admin} = f
  const {sidebarOrder:order} = (await member.board()).preferences
  const set = (value,status=200) => member.request('account/preferences',
    {userId:person.id, revision:0, key:'ticketSidebar', value},status)
  for (const invalid of [{order,hidden:['properties']},{order,hidden:['private']},
    {order:order.slice(1),hidden:[]},{order:[order[1],...order.slice(1)],hidden:[]}]) await set(invalid,400)
  const layout = {order:order.toReversed(),hidden:['execution']}
  await set(layout)
  expect((await member.request('board?scope=workspace')).preferences.ticketSidebar).toEqual(layout)
  expect((await admin.board()).preferences.ticketSidebar).toBeUndefined()
})

test('private ticket drafts require current dispatch access and reject stale saves or cross-scope recovery', async()=>{
  await using f=await hub()
  const {member,person,project,admin,guest,visitor,owner}=f
  const call = (actor,input,status=200) => actor.request('account/ticket-drafts',
    {userId:person.id,projectId:project.id,action:'read',...input},status)
  const grant = role => admin.project(project,'grants',{subjectType:'user',subjectId:person.id,role})
  await grant('viewer')
  const save = {action:'save', text:{title:'草稿一',children:'子任务一'},revision:null}
  await call(member,save,403)
  await call(guest,{userId:visitor.id},403)
  await grant('dispatcher')
  await call(member,{...save,text:{title:'草稿',assigneeId:person.id}},400)
  const {revision}=await call(member,save)
  await call(member,save,409)
  await call(admin,{},403)
  expect(await call(admin,{userId:owner.id})).toEqual({revision:null})
  expect(await call(member,{projectId:null})).toEqual({revision:null})
  expect((await call(member,{})).text).toEqual(save.text)
  expect(JSON.stringify(await member.board(project))).not.toContain('草稿一')
  await grant(null)
  await call(member,{},403)
  await grant('dispatcher')
  await call(member,{action:'delete',revision})
  expect((await call(member,{})).revision).toBeNull()
  const ticket=await member.request('workspace/tickets',{title:'可固定的无项目单',operationId:crypto.randomUUID()})
  await member.request('workspace/tickets/'+ticket.id+'/pin',{pinned:true})
  expect((await member.request('board?scope=workspace')).workIndex.find(t=>t.id===ticket.id).pinned).toBe(true)
})

test('personal agent drafts are scoped, versioned and cannot carry authorizations',async()=>{
  await using f=await hub()
  const {admin,owner,member,person,project,guest,visitor}=f
  const draftId=crypto.randomUUID()
  const call=(actor,data,status=200)=>actor.request('account/agent-drafts',
    {userId:owner.id,projectId:null,action:'list',draftId,...data},status)
  const body={name:'用例检查官',instructions:'仅我可见的配置草稿',description:'',avatar:'🦊',starters:[{label:'说明',prompt:''}]}
  const save={action:'save',revision:null,body}
  const {revision}=await call(admin,save)
  expect((await call(admin,{})).drafts[0]).toMatchObject({name:body.name,id:draftId,revision})
  expect((await call(admin,{action:'read'})).body).toEqual(body)
  await call(admin,save,409)
  await call(admin,{action:'delete',revision:null},409)
  await call(member,{},403)
  await call(member,{userId:person.id,action:'read'},404)
  await call(guest,{userId:visitor.id},403)
  expect((await call(admin,{projectId:project.id})).drafts).toEqual([])
  await call(admin,{...save,projectId:project.id})
  await admin.project(project,'grants',{subjectType:'user',subjectId:person.id,role:'dispatcher'})
  await call(member,{...save,userId:person.id,projectId:project.id},403)
  for (const extra of [{access:{}},{deviceId:project.id},{skills:[]},{mcp:[]},{history:[]},
      {avatar:'https://example.org/avatar'},{name:'超'.repeat(121)}])
    await call(admin,{...save,revision,body:{...body,...extra}},400)
  const bot=await admin.request('library/bots',{name:'说明整理',instructions:'列出不一致之处。'})
  await call(admin,{...save,botId:bot.id})
  expect((await call(admin,{sourceId:bot.id})).drafts).toEqual([])
  await call(member,{userId:person.id,botId:bot.id},403)
  await call(admin,{botId:bot.id,projectId:project.id},403)
  expect(JSON.stringify(await admin.request('board?library=1'))).not.toContain(body.instructions)
  expect(JSON.stringify(await admin.board(project))).not.toContain(body.instructions)
  await call(admin,{action:'delete',revision})
  expect((await call(admin,{})).drafts).toEqual([])
  expect((await call(admin,{projectId:project.id})).drafts.length).toBe(1)
})

test('a restarted server can reopen an unfinished profile with no project or runtime',async()=>{
  const home=mkdtempSync(join(tmpdir(),'dubhive-personal-agent-'))
  let server=createServer({home,port:0})
  try {
    const author=credentials('编辑者')
    const first=connection(server)
    const {id:userId}=await first.request('setup',author)
    const key={userId,projectId:null,draftId:crypto.randomUUID()}
    const body={name:'说明检查',description:'',instructions:'',starters:[],avatar:null}
    const {revision}=await first.request('account/agent-drafts',{...key,action:'save',revision:null,body})
    await server.stop()
    server=createServer({home,port:0})
    const next=connection(server)
    await next.request('login',author)
    expect(await next.request('account/agent-drafts',{...key,action:'read'})).toEqual({revision,body})
    expect((await next.request('board?library=1')).library.bots).toEqual([])
  } finally {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }
})
