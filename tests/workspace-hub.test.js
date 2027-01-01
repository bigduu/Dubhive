import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uid } from 'node:crypto'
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
  const grant=(data,status)=>admin.request('users/'+person.id+'/join',data,status)
  return {admin,member,guest,owner,person,visitor,project,join:grant,async [Symbol.asyncDispose](){
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}
const search=(actor,query)=>actor.request('search',{query})
const create=(actor,path,data)=>actor.request(path,{operationId:uid(),...data})

test('workspace search includes current comments, hides drafts and forgets revoked project content',async()=>{
  await using f=await hub()
  const {admin,member,guest,project}=f
  const base='projects/'+project.id+'/'
  const ticket=await create(admin,base+'tickets',{title:'对齐检索',description:'项目内的 BlueMoon'})
  await create(admin,base+'tickets/'+ticket.id+'/comment',{version:1,body:'汇总 👋 里程碑'})
  const other=await create(admin,'workspace/tickets',{title:'工作空间记录',acceptance:'普通成员能看到 BlueMoon'})
  for (const scope of ['me/', 'workspace/',base]) await create(admin,scope+'knowledge',{title:'指南'+scope,content:'私密正文'})
  expect((await search(member,'BlueMoon')).tickets.map(t=>t.id)).toEqual([other.id])
  expect((await search(guest,'BlueMoon')).tickets.map(t=>t.id)).toEqual([ticket.id])
  expect((await search(guest,'指南')).documents).toEqual([])
  expect((await search(admin,'指南')).documents).toHaveLength(3)
  expect((await search(member,'指南')).documents).toHaveLength(1)
  expect((await search(member,'里程碑')).tickets).toEqual([])
  await f.join({projectId:project.id,role:'viewer'})
  const hit=(await search(member,'里程碑')).tickets[0]
  expect(hit.id).toBe(ticket.id)
  expect(hit.notice.target).toBe('activity')
  expect(hit.excerpt).toContain('里程碑')
  expect((await search(member,'d-001')).tickets[0].id).toBe(ticket.id)
  expect((await search(member,'指南')).documents).toHaveLength(2)
  await admin.project(project,'grants',{subjectId:f.person.id,subjectType:'user',role:null})
  expect((await search(member,'里程碑')).tickets).toEqual([])
  expect(JSON.stringify(await search(member,'指南'))).not.toContain(project.id)
  expect((await search(member,'D-001')).tickets).toEqual([])
})

test('workspace shares only the filter and resolves the results using each member’s access',async()=>{
  await using f=await hub()
  const {admin,member,guest,project}=f
  await create(admin,'workspace/tickets',{title:'公开'})
  await create(admin,'projects/'+project.id+'/tickets',{title:'项目受限'})
  const body={scope:'issues',name:'待分配',visibility:'workspace',definition:{base:'issues',tree:{op:'and',nodes:[{key:'state',values:['triage']}]}}}
  const view=await admin.request('views',body)
  const visible=await member.board()
  expect(visible.savedViews[0]).toMatchObject({...view,...body,canEdit:false})
  expect(visible.workIndex.map(t=>t.title)).toEqual(['公开'])
  await member.request('views/'+view.id,{revision:1,name:'覆盖'},403)
  await admin.request('views',{...body,scope:'board',projectId:project.id},400)
  await admin.request('views',{...body,definition:{tree:{nodes:[{key:'project',values:[project.id]}]}}},400)
  expect((await guest.board()).savedViews).toEqual([])
  await f.join({projectId:project.id,role:'viewer'})
  expect((await member.board()).workIndex).toHaveLength(2)
  expect((await member.board()).savedViews).toHaveLength(1)
  await admin.request('views/'+view.id,{revision:1,visibility:'private'})
  expect((await member.board()).savedViews).toHaveLength(0)
})

test('ownership transfer is atomic and independent from project rights and old sessions',async()=>{
  await using f=await hub()
  const {admin,member,owner,person,visitor,project}=f
  const role=(actor,user,role,status)=>actor.request('users/'+user.id+'/role',{role},status)
  await role(member,person,'owner',403)
  await role(admin,visitor,'owner',409)
  await role(admin,owner,'member',409)
  await role(admin,person,'admin')
  expect((await member.board()).user).toBeNull()
  await member.request('login',credentials('乙'))
  expect((await member.board()).user.admin).toBe(true)
  expect((await member.board()).projects).toEqual([])
  await role(member,owner,'member',403)
  await role(admin,person,'owner')
  await member.request('login',credentials('乙'))
  expect((await member.board()).user.workspaceOwner).toBe(true)
  expect((await admin.board()).user.workspaceOwner).toBeUndefined()
  await role(admin,owner,'owner',403)
  await member.request('users/'+owner.id+'/join',{projectId:project.id,role:'viewer'},403)
  await role(member,owner,'member')
  expect((await admin.board()).user).toBeNull()
  await admin.request('login',credentials('甲'))
  expect((await admin.board()).permissions).toContain('manage')
  expect((await admin.board()).user.admin).toBe(false)
})
