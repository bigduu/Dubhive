import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import manifest from '../examples/opencode/plugin.json'
import { connection } from './http.js'

const {id,name,version:pluginVersion} = manifest
const entry = {id,name,pluginVersion,status:'ready',supportsMcp:true,
  capabilities:{model:true, resume:true, nativeProject:'optional'}}
const permissions = {allowMcp:true,allowModel:true,allowNativeProjects:true}
const offer = (h=entry) => ({harnesses:[h],defaultHarnessId:h.id,sharedProjects:true,sessions:true,nativeSessions:true})

async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-plugins-'))
  const start = () => createServer({home,port:0})
  let server = start()
  const endpoint = {get url(){return server.url}}
  const owner = connection(endpoint)
  const post = (path, data, status) => owner.request(path,{operationId:uid(),...data},status)
  await post('setup',{name:'Admin',password:uid()})
  const page = 'board?scope=workspace&view=plugins'
  const list = async () => (await owner.request(page)).plugins
  const install = () => post('plugins',{action:'install',manifest})
  const set = async (enabled,revision,config=permissions,key=id) => {
    const result = await post('plugins',{action:'update',id:key,enabled,revision,config})
    return result.plugins.find(p => p.id === key)
  }
  async function enroll(h=entry) {
    const {code} = await post('library/pair')
    const auth = await owner.client('register',{code,name:'Lab',workspace:'Lab',harness:h.name,...offer(h)})
    const {client} = connection(endpoint,auth.token)
    const poll = async (item=h) => (await client('poll',offer(item))).job
    await poll()
    return {client,poll,deviceId:auth.deviceId}
  }
  return {owner,post,endpoint,enroll,page,list,install,set,
    async restart(){await server.stop();server=start()},
    async [Symbol.asyncDispose]() {await server.stop();rmSync(home,{recursive:true,force:true})}}
}

test('plugin settings are admin-only, workspace-local, versioned, declarative and durable', async () => {
  await using f = await fixture()
  await using other = await fixture()
  const login = {name:'Owner',password:uid()}
  const account = await f.post('users',login)
  const p = await f.post('projects',{name:'A'})
  await f.post('projects/'+p.id+'/grants',{role:'owner',subjectType:'user',subjectId:account.id})
  const member = connection(f.endpoint)
  await member.request('login',login)
  await member.request(f.page,undefined,403)
  await member.request('plugins',{action:'install',manifest},403)
  await f.post('projects/'+p.id+'/plugins',{action:'install',manifest},404)
  await f.post('plugins',{action:'install',manifest:{...manifest,args:[]}},400)
  await f.install()
  await f.post('plugins',{action:'install',manifest},409)
  const update = {action:'update',enabled:true,revision:1,id,config:permissions}
  await f.post('plugins',{...update,config:{...permissions,command:'/bin/env'}},400)
  await f.post('plugins',{...update,projectId:p.id},400)
  const saved = await f.set(true,1)
  await f.post('plugins',update,409)
  expect(await f.set(true,2)).toEqual(saved)
  await f.restart()
  expect((await f.list()).find(p=>p.id===id)).toEqual(saved)
  expect(await other.list()).toHaveLength(6)
})

test('registration cannot enable an uninstalled, disabled or mismatched plugin, or override policy on refresh', async () => {
  await using f = await fixture()
  const {deviceId,poll} = await f.enroll()
  const read = async () => (await f.owner.request('board?scope=workspace&library=1')).library.devices[0].harnesses[0]
  expect((await read()).pluginProblem).toBe('插件未安装')
  await f.install()
  expect((await read()).pluginProblem).toBe('插件已停用')
  await f.set(true,1,{allowModel:false,allowNativeProjects:false,allowMcp:false})
  await poll()
  expect(await read()).toMatchObject({status:'ready',supportsMcp:false,capabilities:{model:false,nativeProject:'none'}})
  const recipe = {deviceId,harnessId:id,name:'Agent',instructions:'Review'}
  await f.post('library/bots',{...recipe,modelId:'denied'},409)
  await poll({...entry,capabilities:{...entry.capabilities,nativeProject:'required'}})
  expect((await read()).status).toBe('unavailable')
  await f.set(true,2)
  expect(await read()).toMatchObject({supportsMcp:true,capabilities:{nativeProject:'required'}})
  await poll({...entry,pluginVersion:'2.0.0'})
  await f.post('library/bots',recipe,409)
  await poll()
  await f.post('library/bots',recipe)
})

test('Workspace plugin toggle fences queued and active project jobs and invalidates old sessions after re-enable',async()=>{
  await using f = await fixture()
  await f.install()
  await f.set(true,1)
  const {deviceId,client,poll}=await f.enroll()
  const bot=await f.post('library/bots',{deviceId,harnessId:id,name:'Agent',instructions:'Review'})
  const project=await f.post('projects',{name:'Team A'})
  const grant=await f.post('library/grant',{resourceId:bot.id,revision:bot.revision,targetId:project.id})
  const ref={botId:grant.id,botRevision:bot.revision}
  const base='projects/'+project.id+'/'
  const chat=(data,status)=>f.post(base+'chats/send',{...ref,message:'Hello',...data},status)
  const claim=job=>({id:job.id,bindingId:job.bindingId,claimId:uid(),generation:job.generation,
    sessions:true,nativeSessions:true,harnessId:id,pluginVersion,pluginRevision:job.pluginRevision})
  await chat()
  const job=await poll()
  expect(job).toMatchObject({harnessId:id,pluginVersion,pluginRevision:2})
  await client('start',{...claim(job),pluginVersion:'1.1.0'},409)
  await client('start',{...claim(job),pluginRevision:1},409)
  const key=claim(job)
  await client('start',key)
  const receipt={...key,sessionId:uid(),sessionMode:'new',resumable:true}
  await client('report',{...receipt,status:'running'})
  await client('report',{...receipt,status:'completed',summary:'OK'})
  const [prior]=(await f.owner.board(project)).chats
  const ticket=()=>f.post(base+'tickets',{title:'QA',acceptance:'Done',dispatch:ref})
  await ticket()
  const next=await poll()
  await client('start',claim(next))
  await f.post('workspace/tickets',{title:'Workspace',acceptance:'Done',dispatch:{botId:bot.id,botRevision:bot.revision}})
  await f.set(false,2)
  expect(await poll()).toMatchObject({id:next.id,stopRequested:true,revoked:true,prompt:''})
  const workspace=await f.owner.request('board?scope=workspace')
  expect(workspace.assignments[0].status).toBe('failed')
  expect(workspace.bots.some(b=>b.id===bot.id)).toBeFalse()
  await f.set(true,3)
  await chat({chatId:prior.id,revision:prior.revision},409)
  expect(await poll()).toMatchObject({id:next.id,revoked:true})
})

test('built-in policy masks capabilities and disabling a Workspace plugin fences a pending task',async()=>{
  await using f = await fixture()
  const {deviceId,poll}=await f.enroll({id:'codex',name:'Codex',status:'ready',supportsMcp:true})
  const bot=await f.post('library/bots',{deviceId,harnessId:'codex',name:'Agent',instructions:'Review'})
  const submit=status=>f.post('workspace/tickets',{title:'Draft',acceptance:'Done',dispatch:{botId:bot.id,botRevision:bot.revision}},status)
  await submit()
  await f.set(false,1,permissions,'codex')
  expect(await poll()).toBeNull()
  await f.set(true,2,{...permissions,allowModel:false},'codex')
  await submit()
  expect(await poll()).toMatchObject({harnessId:'codex',pluginRevision:3})
})
