import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const uid = () => crypto.randomUUID()
const post = (actor,path,data={},status=200) => actor.request(path,{operationId:uid(),...data},status)
const project = (actor,p,path,data,status) => post(actor,'projects/'+p.id+'/'+path,data,status)
const account = () => ({name:'外部协作者',password:uid()})
async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-guest-'))
  const server = createServer({home,port:0})
  const admin = connection(server), guest = connection(server)
  await admin.request('setup',{name:'管理员',password:uid()})
  const open = await admin.request('projects',{name:'外部协作项目'})
  const closed = await admin.request('projects',{name:'未授权项目'})
  const ticket = await project(admin,open,'tickets',{title:'校对交付资料'})
  await project(admin,closed,'tickets',{title:'内部交付资料'})
  const shared = await post(admin,'workspace/tickets',{title:'无项目内部工单'})
  const invite = {guest:true,projectId:open.id}
  const credentials = account()
  const grant = (p,id,role,status) => project(admin,p,'grants',{subjectId:id,subjectType:'user',role},status)
  const create = async () => {
    const user = await admin.request('users',{...credentials,...invite})
    expect(await guest.request('login',credentials)).toEqual(user)
    return user
  }
  return {server,admin,guest,open,closed,ticket,shared,credentials,invite,grant,create,async [Symbol.asyncDispose]() {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}

test('guest invitations are single-use, tied to a managed project, never team or elevated grants',async()=>{
  await using f = await fixture()
  const {admin,guest,credentials,invite,open,closed,grant} = f
  const team = await admin.request('teams',{name:'内部团队',memberIds:[]})
  for (const path of ['users','invitations']) {
    await admin.request(path,{...credentials,guest:true},400)
    await admin.request(path,{...credentials,...invite,role:'dispatcher'},403)
    await admin.request(path,{...credentials,...invite,teamId:team.id},403)
  }
  const {code} = await admin.request('invitations',invite)
  expect((await admin.board()).invitations[0]).toMatchObject({...invite,role:'viewer'})
  const user = await guest.request('invitations/accept',{...credentials,code,guest:false,admin:true})
  expect(user).toMatchObject({guest:true,admin:false})
  await guest.request('invitations/accept',{...credentials,code},409)
  expect((await guest.board()).permissions).toEqual(['view'])
  await admin.request('teams',{...team,memberIds:[user.id]},403)
  for (const role of ['dispatcher','reviewer','owner']) await grant(open,user.id,role,403)
  await grant(closed,user.id,'viewer')
  expect((await guest.board()).projects.map(p=>p.id)).toEqual([open.id,closed.id])
  await guest.request('projects',{name:'自行创建'},403)
  await guest.request('invitations',invite,403)
  const reset = await admin.request('users/'+user.id+'/reset',{})
  expect((await guest.board()).user).toBeNull()
  expect((await guest.request('account/reset',{code:reset.code,password:uid()})).guest).toBe(true)
  expect((await guest.board()).permissions).toEqual(['view'])
})

test('guest reads granted project tickets only, even via direct resource, download and workspace requests', async()=>{
  await using f = await fixture()
  const {admin,guest,open,closed,ticket,shared} = f
  const user = await f.create()
  await post(admin,'workspace/knowledge',{title:'空间内资料',content:'仅供内部查阅'})
  await project(admin,open,'knowledge',{title:'项目文档',content:'仅供内部查阅'})
  const {code} = await project(admin,open,'pair')
  const {deviceId} = await admin.client('register',{code,name:'内部工作机',workspace:'本机目录',harness:'ACP'})
  await project(admin,open,'bots',{deviceId,name:'内部智能体',instructions:'内部配方'})
  const state = await guest.board()
  expect(state.user).toMatchObject({guest:true})
  expect(state.users).toEqual([user])
  expect(state.projects.map(p=>p.id)).toEqual([open.id])
  expect(state.workIndex.map(t=>t.title)).toEqual([ticket.title])
  expect(state.workspaceActions).toMatchObject({dispatch:false,manage:false})
  expect(state.ticketActions[ticket.id]).toMatchObject({canEdit:false,canSubmit:false,canComment:false})
  for (const key of ['bots','devices','knowledge','projectSkills','workflows','automations','repositories','savedViews'])
    expect(state[key],key).toEqual([])
  expect(JSON.stringify(state)).not.toMatch(/未授权项目|内部交付资料|无项目内部工单|内部工作机|内部智能体|内部配方|仅供内部查阅/)
  await guest.board(closed,404)
  for (const path of ['board?scope=workspace','board?library=1','board?hub=personal','board?hub=documents',
    'board?project='+open.id+'&hub=documents','download/cli','download/manage'])
    await guest.request(path,undefined,403)
  for (const path of ['library/pair','library/bots','library/skills','workspace/tickets','workspace/workflows','workspace/knowledge',
    'workspace/knowledge/history','workspace/chats/send','me/knowledge','workspace/tickets/'+shared.id+'/follow'])
    await post(guest,path,{},403)
  for (const action of ['dispatch','review','triage','comment','edit','continue','submit'])
    await project(guest,open,'tickets/'+ticket.id+'/'+action,{version:1},403)
  for (const action of ['tickets','knowledge','knowledge/history','chats/send','pair','grants','automations','bots','workflows'])
    await project(guest,open,action,{},403)
  await project(guest,closed,'tickets',{},404)
  await post(admin,'workspace/tickets',{title:'不能分给访客',assigneeId:user.id},409)
  await post(admin,'workspace/tickets/'+shared.id+'/comment',{version:1,body:'@'+user.name,mentions:[user.id]},409)
})

test('access removal immediately closes active event streams and hides personal notifications from the guest',async()=>{
  await using f = await fixture()
  const {server,admin,guest,open,ticket,credentials,grant} = f
  const user = await f.create()
  const login = await fetch(server.url+'/api/login',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(credentials)})
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const stream = query=>fetch(server.url+'/api/events?'+query,{headers:{cookie},signal:AbortSignal.timeout(5000)})
  expect((await stream('scope=workspace')).status).toBe(404)
  const response = await stream('project='+open.id)
  expect(response.status).toBe(200)
  const reader = response.body.getReader()
  const read = async()=>new TextDecoder().decode((await reader.read()).value)
  expect(await read()).toContain('event: progress')
  const path = 'tickets/'+ticket.id+'/'
  await project(guest,open,path+'read',{version:1})
  await project(guest,open,path+'follow',{subscribed:true})
  await project(admin,open,path+'comment',{version:1,body:'更新了交付说明'})
  const list = async()=>(await guest.request('notifications',{action:'list'})).rows
  const before = await list()
  expect(before[0]).toMatchObject({ticketId:ticket.id,projectId:open.id})
  await grant(open,user.id,null)
  let events = ''
  while (true) {
    const frame = await read()
    if (!frame) break
    events += frame
  }
  expect(events).toContain('event: revoked')
  expect(await list()).toEqual([])
  await guest.request('notifications',{action:'read',id:before[0].id},404)
  expect((await guest.board()).workIndex).toEqual([])
  await guest.board(open,404)
  expect((await stream('project='+open.id)).status).toBe(404)
})
