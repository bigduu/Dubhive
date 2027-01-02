import { activeClients } from '../apps/web/client-groups.js'
import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const uid = () => crypto.randomUUID()
const native = {sharedProjects:true,sessions:true,nativeSessions:true}
async function setup() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-library-'))
  let app=createServer({port:0,home})
  const site = { get url() { return app.url } }
  const owner=connection(site), member=connection(site)
  await owner.request('setup',{name:'主管',password:uid()})
  const credentials={name:'乙管理员',password:uid()}
  const person=await owner.request('users',credentials)
  await member.request('login',credentials)
  const [a,b,c]=await Promise.all(['甲方研发','乙方运营','丙方'].map(name=>owner.request('projects',{name})))
  const write=(p,path,data={},status,user=owner)=>user.project(p,path,{operationId:uid(),...data},status)
  const role=(p,role)=>write(p,'grants',{role,subjectId:person.id,subjectType:'user'})
  await role(b,'owner')
  const device=async p=>{
    const {code}=await write(p,'pair')
    const result=await connection(site).client('register',{code,harness:'ACP',name:'专用机器',workspace:'甲方内部目录',
      skills:[{id:'lint',version:'3',name:'排版'}],supportsMcp:true,
      mcp:[{id:'docs',name:'查询',tools:['lookup']},{id:'hidden',name:'未共享的能力',tools:['other']}]})
    return {...result,client:connection(site,result.token).client}
  }
  const {deviceId,client}=await device(a)
  const skill=await write(a,'skills',{name:'品牌',text:'保持简明'})
  const base={name:'项目编辑',deviceId,instructions:'校对文稿',skills:[{id:'lint',version:'3'}],
    mcp:[{id:'docs',tools:['lookup']}],projectSkills:[{id:skill.id,revision:1}]}
  const bot=await write(a,'bots',base)
  const list=async (actor=owner)=>(await actor.request('board?library=1')).library.items
  const grant=async(kind,id,extra={},status,actor=owner)=>{
    const resource=(await list()).find(r=>r.kind===kind && r.id===id)
    return actor.request('library/grant',{
      operationId:uid(),resourceId:resource?.resourceId ?? id,targetId:b.id,revision:1,...extra
    },status)
  }
  const revoke=(id,actor=owner,status)=>actor.request('library/revoke',{operationId:uid(),grantId:id},status)
  const poll=async (options={})=>(await client('poll',{...native,...options})).job
  const assign=(p,id,title,rev=1,status)=>write(p,'tickets',{title,acceptance:'逐项完成',dispatch:{botId:id,botRevision:rev}},status)
  return {a,b,c,role,owner,member,base,deviceId,client,device,skill,bot,write,list,grant,revoke,poll,assign,
    async restart(){await app.stop();app=createServer({port:0,home})},
    async [Symbol.asyncDispose]() {await app.stop();rmSync(home,{recursive:true,force:true})}}
}

test('the directory is opt-in and sharing requires resource ownership, a compatible Client and honors access policies',async()=>{
  await using f=await setup()
  const {owner,member,a,b,base,bot,write,grant,list,poll}=f
  expect((await owner.board(b)).library).toBeUndefined()
  expect(JSON.stringify(await list(member))).not.toContain(bot.name)
  await grant('bot',bot.id,{},409)
  await poll()
  await grant('bot',bot.id,{},404,member)
  await grant('bot',bot.id,{revision:2},409)
  await grant('bot',bot.id,{targetId:a.id},409)
  await f.role(a,'dispatcher')
  const restricted=await write(a,'bots',{...base,access:{mode:'members',memberIds:[(await member.board(a)).user.id]}})
  await f.role(a,'viewer')
  await grant('bot',restricted.id,{},404,member)
  await f.role(a,null)
  const operationId=uid()
  const g=await grant('bot',bot.id,{operationId})
  expect(await grant('bot',bot.id,{operationId})).toEqual(g)
  await grant('bot',bot.id,{},409)
  const target=await member.board(b)
  const row=(await list(member)).find(r=>r.kind==='bot')
  expect(row.imported).toBe(true)
  expect(row.canShare).toBe(false)
  expect(row.grants[0].canRevoke).toBe(true)
  expect(target.devices[0].mcp.map(s=>s.id)).toEqual(['docs'])
  expect(target.devices[0].pairingId).toBeUndefined()
  for (const text of ['甲方内部目录',a.id,bot.id,'未共享的能力',f.deviceId]) expect(JSON.stringify([target,row])).not.toContain(text)
  await write(b,'bots',{...base,id:g.id,revision:1,deviceId:g.bindingId},403)
  await write(b,'bots',{name:'复用',instructions:'试用',deviceId:g.bindingId},403)
  await grant('bot',g.id,{targetId:f.c.id},404)
  await write(b,'skills',{...g.projectSkills[0],name:'编辑',text:'改变'},403)
  await write(b,'bots',{name:'草稿',instructions:'测试',projectSkills:g.projectSkills},403)
  await f.revoke(g.id,member)
  const after=await member.board(b)
  expect(after.bots).toHaveLength(0)
  expect(after.projectSkills).toHaveLength(0)
  expect(after.devices[0].revoked).toBe(true)
})

test('a shared machine offers only its own jobs, fences claims across projects and drains revocations',async()=>{
  await using f=await setup()
  const {a,b,client,grant,poll,assign,bot,device,owner}=f
  await poll()
  const g=await grant('bot',bot.id)
  const stranger=await device(b)
  await assign(b,g.id,'仅在乙执行')
  expect((await client('poll',{})).job).toBeNull()
  const job=await poll()
  expect(job.projectId).toBe(b.id)
  expect(job.bindingId).toBe(g.bindingId)
  expect(job.prompt).toContain('保持简明')
  const key={id:job.id,generation:job.generation,claimId:uid(),bindingId:g.bindingId}
  await stranger.client('start',{...key,...native},403)
  await client('start',{...key,...native,bindingId:undefined},404)
  await client('start',{...key,...native})
  await assign(a,bot.id,'甲的文档')
  const other=(await owner.board(a)).assignments[0]
  await client('start',{...native,id:other.id,generation:other.generation,claimId:uid()},409)
  await f.restart()
  expect((await poll()).id).toBe(job.id)
  await f.revoke(g.id)
  expect(await poll({executing:key})).toMatchObject({bindingId:key.bindingId,stopRequested:true,prompt:''})
  await client('report',{...key,status:'not_started',notice:'已停止'})
  expect((await owner.board(b)).tickets[0].status).toBe('backlog')
  const home=await poll()
  expect(home.projectId).toBe(a.id)
  expect(home.bindingId).toBeUndefined()
  expect(home.prompt).not.toContain('仅在乙执行')
})

test('runtime, MCP and Skill grants compose without widening capabilities or following later edits',async()=>{
  await using f=await setup()
  const {a,b,deviceId,write,owner,grant,base,skill,assign}=f
  await f.poll()
  const runtime=await grant('runtime',deviceId)
  const d=runtime.bindingId
  expect((await owner.board(b)).devices[0]).toMatchObject({skills:[],mcp:[]})
  const m=await grant('mcp','docs')
  const local=await grant('localSkill','lint')
  expect([m.bindingId,local.bindingId]).toEqual([d,d])
  const project=await grant('skill',skill.id)
  await write(a,'skills',{id:skill.id,revision:1,name:'品牌',text:'不自动同步'})
  expect((await owner.board(b)).projectSkills[0].text).toBe('保持简明')
  const input={...base,deviceId:d,projectSkills:project.projectSkills}
  await write(b,'bots',{...input,mcp:[{id:'hidden',tools:['other']}]},409)
  const bot=await write(b,'bots',input)
  expect((await f.list()).find(item=>item.id===bot.id).canShare).toBe(false)
  await assign(b,bot.id,'等待执行')
  await f.revoke(m.id)
  expect(await f.poll()).toBeNull()
  const board=await owner.board(b)
  expect(board.devices[0].mcp).toEqual([])
  expect(board.devices[0].skills).toHaveLength(1)
  expect(board.bots[0].canInvoke).toBe(false)
  expect(board.tickets[0].status).toBe('backlog')
  const repaired=await write(b,'bots',{...input,id:bot.id,revision:board.bots[0].revision,mcp:[]})
  await assign(b,bot.id,'补充任务',repaired.revision)
  expect((await f.poll()).mcp).toEqual([])
  await f.revoke(project.id)
  expect(await f.poll()).toBeNull()
})

test('edited configurations invalidate sessions, and removing an unrelated project role does not revoke a workspace grant',async()=>{
  await using f=await setup()
  const {a,b,write,owner,grant,bot,poll,base,member}=f
  await poll()
  const g=await grant('bot',bot.id)
  const chat=await write(b,'chats/send',{botId:g.id,botRevision:1,message:'乙方私密问题'})
  expect((await poll()).prompt).toContain('乙方私密问题')
  await write(a,'chats/'+chat.id+'/read',{},404)
  await write(a,'bots',{...base,id:bot.id,revision:1,access:{mode:'private'}})
  expect((await owner.board(b)).bots).toHaveLength(0)
  expect(await poll()).toBeNull()
  await f.role(a,'owner')
  await grant('skill',f.skill.id,{},404,member)
  const skill=await write(a,'skills',{name:'协作规范',text:'独立的工作空间文档'},200,member)
  const share=targetId=>member.request('library/grant',{operationId:uid(),resourceId:skill.id,revision:1,targetId})
  await share(b.id)
  await f.role(a,null)
  expect((await owner.board(b)).projectSkills[0].text).toBe('独立的工作空间文档')
  expect((await f.list(member)).find(r=>r.id===skill.id).canEdit).toBe(true)
  await f.role(b,'viewer')
  await f.role(b,'owner')
  expect((await owner.board(b)).projectSkills).toEqual([])
})

test('a private agent remains owner-only across an explicit grant, even for a destination manager',async()=>{
  await using f=await setup()
  const {a,b,member,write,base,grant,owner}=f
  await f.poll()
  const bot=await write(a,'bots',{...base,access:{mode:'private'}})
  await f.role(a,'owner')
  await grant('bot',bot.id,{},404,member)
  await f.role(a,null)
  const g=await grant('bot',bot.id)
  const target=await member.board(b)
  expect(target.bots[0].canInvoke).toBe(false)
  expect(target.bots[0].instructions).toBe('')
  expect(target.projectSkills).toHaveLength(0)
  expect(target.devices[0].mcp).toHaveLength(0)
  expect((await owner.board(b)).bots[0].canInvoke).toBe(true)
  await write(b,'chats/send',{botId:g.id,botRevision:1,message:'不应被处理'},403,member)
  await f.assign(b,g.id,'仅本人可以派发')
  expect((await f.poll()).projectId).toBe(b.id)
})

test('workspace consent on a project-created agent preserves the direct grant and every additional alias',async()=>{
  await using f=await setup()
  const {owner,a,b,bot,grant,list,poll}=f
  await poll()
  const alias=await grant('bot',bot.id)
  const update=record=>owner.request('library/bots',{...record,operationId:uid()})
  const shared=await update({...bot,workspaceShared:true})
  expect(shared.revision).toBe(bot.revision)
  const privateWorkspace=await update({...shared,workspaceShared:false})
  expect(privateWorkspace.revision).toBe(bot.revision)
  const item=(await list()).find(r=>r.kind==='bot' && r.id===bot.id)
  expect(item.grants.map(g=>g.targetResourceId)).toEqual([bot.id,alias.id])
  for (const [p,id] of [[a,bot.id],[b,alias.id]]) {
    const projected=(await owner.board(p)).bots.find(b=>b.id===id)
    expect(projected.canInvoke).toBe(true)
    expect(projected.workspaceShared).toBeUndefined()
    expect(projected.sharingRevision).toBeUndefined()
  }
})

test('one Client appears once across independent project bindings, preferring an explicit runtime', async()=>{
  await using f=await setup()
  const {owner,b,bot,base,write,a,grant,deviceId}=f
  await f.poll()
  const second=await write(a,'bots',{...base,name:'第二位编辑'})
  const firstGrant=await grant('bot',bot.id)
  const secondGrant=await grant('bot',second.id)
  const aliases=(await owner.board(b)).devices
  expect(aliases).toHaveLength(2)
  expect(firstGrant.bindingId).not.toBe(secondGrant.bindingId)
  expect(activeClients(aliases)).toHaveLength(1)
  const runtime=await grant('runtime',deviceId)
  const {devices}=await owner.board(b)
  expect(JSON.stringify(devices)).not.toContain(deviceId)
  expect(activeClients(devices).map(d=>d.id)).toEqual([runtime.bindingId])
  expect(activeClients([...devices].reverse())[0].skills).toEqual([])
  const sameName={id:uid(),name:aliases[0].name}
  expect(activeClients([...devices,sameName])).toHaveLength(2)
})

test('a live Client exposes presence only through each visible and current runtime grant', async()=>{
  await using f=await setup()
  const {owner,member,b,c,deviceId,grant,revoke,list,poll}=f
  await poll()
  const local=await grant('runtime',deviceId)
  const sibling=await grant('runtime',deviceId,{targetId:c.id})
  const directory=await list(member)
  expect(directory.find(r=>r.id===local.bindingId)).toMatchObject({online:true,imported:true})
  for (const hidden of [deviceId,sibling.bindingId,sibling.id,c.id]) {
    expect(JSON.stringify(directory)).not.toContain(hidden)
  }
  expect((await member.board(b)).devices[0]).toMatchObject({online:true,id:local.bindingId})
  await revoke(local.id)
  await poll()
  const archived=(await member.board(b)).devices[0]
  expect(archived).toMatchObject({revoked:true,online:false,lastSeenAt:null})
  expect(archived.clientGroup).toBeUndefined()
  expect(await list(member)).toHaveLength(0)
  expect((await owner.board(c)).devices[0]).toMatchObject({online:true,id:sibling.bindingId})
})
