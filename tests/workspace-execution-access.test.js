import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const post = (actor,path,data,status) => actor.request(path,{operationId:uid(),...data},status)
const board = actor => actor.request('board?scope=workspace')
const send = (actor,bot,status) => post(actor,'workspace/tickets',{title:'发布前核对',acceptance:'列出检查项',
  dispatch:{botId:bot.id, botRevision:bot.revision}},status)
async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-detached-runtime-'))
  const server = createServer({home,port:0})
  const admin = connection(server)
  await admin.request('setup',{name:'管理员',password:uid()})
  const account = async name => {
    const credentials = {name,password:uid()}
    const user = await admin.request('users',credentials)
    const actor = connection(server)
    await actor.request('login',credentials)
    return {...actor,id:user.id}
  }
  const owner = await account('本人'), colleague = await account('协作者')
  const {code} = await owner.request('library/pair',{})
  const {token,deviceId} = await owner.client('register',{code,name:'工作机',harness:'ACP',workspace:'原有工作目录',
    supportsMcp:true,mcp:[{name:'本机工具',id:'local-tool',tools:['read']}]})
  const {client} = connection(server,token)
  const native = {sharedProjects:true,sessions:true,nativeSessions:true,models:true}
  const poll = async executing => (await client('poll',{...native,executing})).job
  await poll()
  const skill = await post(owner,'library/skills',{name:'私有规范',text:'内部文字要求'})
  const save = (patch,status) => post(owner,'library/bots',patch,status)
  const data = {deviceId,name:'工作空间助手',instructions:'非公开操作指引',modelId:'custom-model',
    mcp:[{id:'local-tool',tools:['read']}],projectSkills:[{id:skill.id,revision:1}]}
  const start = async job => {
    const claim = {id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
    await client('start',{...claim,...native,modelId:job.modelId})
    const receipt = {...claim,sessionId:uid()}
    await client('report',{...receipt,status:'running',sessionMode:'new',resumable:true})
    return receipt
  }
  return {admin,owner,colleague,deviceId,client,poll,data,save,start,async [Symbol.asyncDispose]() {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}

test('workspace sharing requires explicit consent and the invocation allowlist, including for admins',async()=>{
  await using f = await fixture()
  const {admin,owner,colleague,data,save,deviceId,poll} = f
  await save({...data,workspaceShared:'true'},400)
  await save({...data,workspaceShared:true,access:{mode:'private'}},400)
  const agent = await save(data)
  expect(agent.workspaceShared).toBe(false)
  expect((await board(owner)).bots[0]).toMatchObject({id:agent.id,canInvoke:true})
  expect((await board(admin)).bots).toEqual([])
  await send(admin,agent,404)
  await send(colleague,agent,404)
  const shared = await save({...agent,workspaceShared:true,access:{mode:'members',memberIds:[colleague.id]}})
  const peerBoard = await board(colleague)
  expect(peerBoard.bots[0]).toMatchObject({id:shared.id,canInvoke:true,workspaceShared:true})
  expect(peerBoard.devices[0].online).toBe(true)
  for (const value of [deviceId,data.instructions,data.modelId,'原有工作目录','本机工具','local-tool','私有规范','内部文字要求'])
    expect(JSON.stringify(peerBoard)).not.toContain(value)
  await send(admin,shared,404)
  await post(colleague,'workspace/chats/send',{botId:shared.id,botRevision:shared.revision,message:'只对本人可用'},404)
  await send(colleague,shared)
  const job = await poll()
  expect(job.bindingId).toBe(peerBoard.devices[0].id)
  expect(job.bindingId).not.toBe(deviceId)
  expect(job.modelId).toBe(data.modelId)
  expect(job.prompt).toContain('内部文字要求')
  expect(job.mcp).toEqual(data.mcp)
  for (const actor of [colleague,admin]) {
    const state = JSON.stringify((await board(actor)).assignments)
    for (const value of [data.instructions,data.modelId,'local-tool','私有规范','内部文字要求'])
      expect(state).not.toContain(value)
  }
  await save({...shared,workspaceShared:false})
  expect(await poll()).toBeNull()
  const history = await board(colleague)
  expect(history.bots).toEqual([])
  expect(history.devices).toEqual([])
  expect(history.assignments[0].status).toBe('failed')
  expect(JSON.stringify(history)).not.toContain('local-tool')
})

test('revoking a detached runtime fences further work but a matching final delivery can still be reviewed',async()=>{
  await using f = await fixture()
  const {owner,colleague,data,save,deviceId,poll,client,start} = f
  const bot = await save({...data,workspaceShared:true})
  await send(colleague,bot)
  const receipt = await start(await poll())
  await post(owner,'library/devices/'+deviceId+'/revoke',{})
  await client('poll',{sharedProjects:true},403)
  await client('report',{...receipt,status:'completed',summary:'原交付',sessionId:uid()},409)
  await client('report',{...receipt,status:'completed',summary:'原交付'})
  const state = await board(colleague)
  expect(state.bots).toEqual([])
  expect(state.assignments[0]).toMatchObject({status:'review',summary:'原交付'})
  await send(colleague,bot,404)
})

test('withdrawing access interrupts the running task; re-sharing cannot restore the old claim',async()=>{
  await using f = await fixture()
  const {owner,colleague,data,save,poll,client,start} = f
  const bot = await save({...data,workspaceShared:true})
  await send(colleague,bot)
  const receipt = await start(await poll())
  const hidden = await save({...bot,workspaceShared:false})
  await save({...hidden,workspaceShared:true})
  expect(await poll(receipt)).toMatchObject({stopRequested:true,revoked:true,prompt:'',skills:[],mcp:[]})
  await client('report',{...receipt,status:'stopped'})
  expect((await board(owner)).assignments[0].status).toBe('stopped')
  expect(await poll()).toBeNull()
})

const directory = async actor => (await actor.request('board?scope=workspace&library=1')).library
test('a callable workspace agent has one read-only directory entry, even without projects',async()=>{
  await using f = await fixture()
  const {owner,colleague,admin,data,save,deviceId} = f
  const bot = await save({...data,description:'准备交付摘要',workspaceShared:true,
    access:{mode:'members',memberIds:[colleague.id]}})
  const library = await directory(colleague)
  expect(library.items).toHaveLength(1)
  expect(library.items[0]).toMatchObject({id:bot.id,kind:'bot',name:bot.name,description:bot.description,
    ownerName:'本人',canInvoke:true,workspaceShared:true,online:true,canEdit:false,canShare:false,grants:[]})
  expect(library.bots).toEqual([])
  expect(library.devices).toEqual([])
  expect((await directory(admin)).items).toEqual([])
  for (const value of [deviceId,data.instructions,data.modelId,'原有工作目录','本机工具','local-tool','私有规范','内部文字要求','memberIds','sharingRevision'])
    expect(JSON.stringify(library)).not.toContain(value)
  await post(colleague,'library/bots',bot,404)
  const project=await admin.request('projects',{name:'外部审阅'})
  const guest=await admin.request('users',{name:'访客',password:uid(),guest:true,projectId:project.id})
  expect((await directory(admin)).members.map(m=>m.id)).not.toContain(guest.id)
  await save({...bot,access:{mode:'members',memberIds:[guest.id]}},409)
  const edited=await save({...bot,workspaceShared:false})
  expect((await directory(colleague)).items).toEqual([])
  expect((await directory(owner)).bots[0].sharingRevision).toBe(edited.sharingRevision)
})

test('workspace opt-in changes are serialized separately from recipe revisions and preserve authorized projects',async()=>{
  await using f = await fixture()
  const {owner,colleague,admin,data,save,poll} = f
  const project=await admin.request('projects',{name:'研发'})
  const path='projects/'+project.id+'/'
  for (const [actor,role] of [[owner,'owner'],[colleague,'dispatcher']])
    await post(admin,path+'grants',{subjectType:'user',subjectId:actor.id,role})
  const bot = await save({...data,workspaceShared:true,access:{mode:'members',memberIds:[colleague.id]}})
  const alias=await post(owner,'library/grant',{targetId:project.id,resourceId:bot.id,revision:bot.revision})
  const entries=async()=> (await directory(colleague)).items.filter(i=>i.kind==='bot')
  const merged=await entries()
  expect(merged).toHaveLength(1)
  expect(merged[0]).toMatchObject({id:bot.id,canInvoke:true,grants:[{projectId:project.id,targetResourceId:alias.id,canRevoke:false}]})
  await send(colleague,bot)
  await post(colleague,path+'tickets',{title:'项目派工',acceptance:'说明变更',dispatch:{botId:alias.id,botRevision:bot.revision}})
  const edit = {...bot,operationId:uid(),workspaceShared:false}
  const hidden = await save(edit)
  expect(hidden).toMatchObject({revision:bot.revision,sharingRevision:1,workspaceShared:false})
  expect(await save(edit)).toEqual(hidden)
  expect((await board(colleague)).assignments[0].status).toBe('failed')
  await send(colleague,bot,404)
  const local=await colleague.board(project)
  expect(local.bots[0]).toMatchObject({id:alias.id,revision:bot.revision,canInvoke:true})
  expect((await entries()).map(i=>i.id)).toEqual([alias.id])
  expect((await poll()).id).toBe(local.assignments[0].id)
  await save({...bot,name:'过时的编辑'},409)
  const restored=await save({...hidden,workspaceShared:true})
  expect(restored).toMatchObject({revision:bot.revision,sharingRevision:2,workspaceShared:true})
  await save({...bot,workspaceShared:false},409)
  expect(await entries()).toEqual(merged)
  const changed=await save({...restored,name:'更新配置'})
  expect(changed.revision).toBe(bot.revision+1)
  expect((await colleague.board(project)).bots).toEqual([])
})

test('chat is opt-in independently of dispatch, scoped per person and retired on withdrawal', async()=>{
  await using f = await fixture()
  const {admin,owner,colleague,data,save,poll,client,start} = f
  const index = async actor=>(await actor.request('board?hub=personal')).personal
  const talk=(actor,bot,extra={},status)=>post(actor,'workspace/chats/send',{botId:bot.id,botRevision:bot.revision,
    message:'我的私人问题',...extra},status)
  const shared=await save({...data,allowChat:true,access:{mode:'members',memberIds:[colleague.id]}})
  expect((await index(colleague))[0].bots[0].id).toBe(shared.id)
  expect((await board(colleague)).bots).toEqual([])
  await send(colleague,shared,404)
  await talk(admin,shared,{},404)
  const {id}=await talk(colleague,shared)
  const first=await poll()
  const receipt=await start(first)
  await client('report',{...receipt,status:'completed',summary:'私密信息'})
  await post(owner,'workspace/chats/'+id+'/read',{},404)
  const mine=await talk(owner,shared)
  const second=await poll()
  expect(first.thread.id).not.toBe(second.thread.id)
  expect(id).not.toBe(mine.id)
  await client('report',{...await start(second),status:'completed',summary:'另一个人'})
  const active=await save({...shared,workspaceShared:true})
  const [context]=await index(colleague)
  expect(context.chats[0]).toMatchObject({id,canSend:true})
  await talk(colleague,active)
  const claim=await start(await poll())
  const hidden=await save({...active,allowChat:false})
  const restored=await save({...hidden,allowChat:true})
  expect(restored.revision).toBe(shared.revision)
  expect(await poll(claim)).toMatchObject({stopRequested:true,prompt:''})
  await client('report',{...claim,status:'stopped'})
  await talk(colleague,restored,{chatId:id,revision:context.chats[0].revision},409)
  expect((await index(owner))[0].chats[0].canSend).toBe(true)
  expect(JSON.stringify(await index(colleague))).not.toContain(mine.id)
})
