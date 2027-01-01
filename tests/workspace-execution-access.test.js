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
