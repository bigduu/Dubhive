import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uid } from 'node:crypto'
import { createServer } from '../apps/server/index.js'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { connection } from './http.js'

const board = user => user.request('board?scope=workspace')
const post = (user, path, data={}, status) => user.request('workspace/tickets'+path, {operationId:uid(),...data}, status)
async function setup() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-workspace-tickets-'))
  let server = createServer({home,port:0})
  const site = {get url(){return server.url}}
  const admin = connection(site), member = connection(site)
  await admin.request('setup',{name:'主管',password:uid()})
  const account = {name:'技术支持',password:uid()}
  const {id} = await admin.request('users',account)
  await member.request('login',account)
  return {admin, member, id, guest:connection(site),
    async restart(){await server.stop(); server=createServer({home,port:0})},
    async [Symbol.asyncDispose](){await server.stop(); rmSync(home,{recursive:true,force:true})}}
}

test('members can triage, discuss, submit and accept work with zero projects', async () => {
  await using f=await setup()
  const {admin,member,id}=f
  const t=await post(member,'',{title:'验证菜单',acceptance:'可以用键盘关闭'})
  const path='/'+t.id+'/'
  expect(await board(admin)).toMatchObject({scope:'workspace',projectId:null,projects:[],projectActions:{},
    triage:[{id:t.id,projectId:null}],workIndex:[{id:t.id,projectId:null}]})
  await post(admin,path+'edit',{assigneeId:id,version:t.version})
  await post(admin,path+'comment',{version:2,body:'请确认 @技术支持',mentions:[id]})
  await f.restart()
  const queue=await board(member)
  expect(queue.tickets[0].assigneeId).toBe(id)
  expect(queue.triage).toHaveLength(0)
  const {rows}=await member.request('notifications',{action:'list'})
  expect(rows[0]).toMatchObject({projectId:null,ticketId:t.id})
  await post(admin,path+'submit',{version:2,summary:'代交'},403)
  await post(member,path+'submit',{version:2,summary:'Escape 可以关闭'})
  expect((await admin.board()).reviews[0]).toMatchObject({projectId:null,id:t.id})
  await post(admin,path+'review',{version:3,decision:'accept'})
  expect((await member.board()).workIndex[0].status).toBe('accepted')
})

test('workspace tickets cannot reach project data or grant access to project operations',async()=>{
  await using f=await setup()
  const {admin,member,id,guest}=f
  const project=await admin.request('projects',{name:'受限项目'})
  const hidden=await admin.project(project,'tickets',{title:'内部工单',operationId:uid()})
  const t=await post(admin,'',{description:'共享工单',assigneeId:id})
  expect((await member.board()).workIndex.map(t=>t.title)).toEqual(['共享工单'])
  expect((await admin.board(project)).tickets.map(t=>t.id)).toEqual([hidden.id])
  await post(guest,'',{title:'未登录'},401)
  await post(admin,'',{title:'范围有误',projectId:project.id},409)
  await post(admin,'',{title:'不能跨域',parentId:hidden.id},404)
  await post(admin,'/'+hidden.id+'/edit',{version:1,title:'不能跨域'},404)
  await post(admin,'',{title:'越权',acceptance:'可通过',dispatch:{botId:uid(),botRevision:1}},404)
  await admin.request('workspace/repositories',{},404)
  await admin.request('projects/'+WORKSPACE_SCOPE+'/tickets',{title:'伪项目'},404)
  await admin.request('board?project='+WORKSPACE_SCOPE,undefined,404)
  await admin.request('board?scope=workspace&project='+project.id,undefined,400)
  await admin.project(project,'grants',{subjectType:'user',subjectId:id,role:'viewer'})
  expect((await board(admin)).tickets[0].assigneeId).toBe(id)
  const rows=[{id:t.id,version:1,projectId:null}]
  const edit=items=>({rows:items,key:'priority',value:'high',operationId:uid(),offerUndo:true})
  await member.request('tickets/edit',edit([...rows,{id:hidden.id,projectId:project.id,version:1}]),403)
  const {undo}=await member.request('tickets/edit',edit(rows))
  expect((await board(member)).tickets[0].priority).toBe('high')
  await member.request('tickets/undo',{undo,operationId:uid()})
  await admin.request('users/'+id+'/disable',{})
  expect((await board(admin)).tickets[0].assigneeId).toBeNull()
  expect((await board(member)).user).toBeNull()
  await post(member,'',{title:'停用后'},401)
})
