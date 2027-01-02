import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { openJournal } from '../apps/cli/journal.js'
import { setup, execute } from '../apps/cli/service.js'
import { localKey } from '../apps/cli/shared.js'
import { WORKSPACE_ID } from '../packages/resource-wire.js'
import { connection } from './http.js'

test('regranting to the enrollment project requires a fresh binding, including progress and heartbeats',async()=>{
  const home = mkdtempSync(join(tmpdir(),'dubhive-wire-'))
  let server = createServer({home,port:0})
  const site = { get url() { return server.url } }
  try {
    const owner=connection(site)
    await owner.request('setup',{name:'管理员',password:uid()})
    const p=await owner.request('projects',{name:'原项目'})
    const edit=(action,data={})=>owner.project(p,action,{operationId:uid(),...data})
    const command=(action,data)=>owner.request('library/'+action,{operationId:uid(),...data})
    const {code}=await edit('pair')
    const inventory={defaultHarnessId:'custom',harnesses:[{id:'custom',name:'Local',supportsMcp:true,status:'ready'}]}
    const {token,deviceId}=await connection(site).client('register',{...inventory,name:'工作机',harness:'Local',
      code,workspace:'原目录',mcp:[{id:'local',name:'旧工具',tools:['read']}]})
    const {client}=connection(site,token)
    const poll=async(data={})=>(await client('poll',{...inventory,sharedProjects:true,sameProjectBindings:true,
      supportsRefresh:true,...data})).job
    await poll()
    const items=async()=>(await owner.request('board?library=1')).library.items
    const runtime=(await items()).find(r=>r.id===deviceId)
    const revoke=grantId=>command('revoke',{grantId})
    const grant=r=>command('grant',{resourceId:r.resourceId,revision:r.revision,targetId:p.id})
    const tool=(await items()).find(r=>r.kind==='mcp')
    await revoke(tool.grants[0].id)
    await poll({supportsRefresh:false})
    expect((await owner.board(p)).devices.find(d=>d.id===deviceId).mcp).toEqual([])
    await revoke(runtime.grants[0].id)
    const handle=await grant(runtime)
    expect(handle.bindingId).not.toBe(deviceId)
    const bot=await edit('bots',{name:'写作',instructions:'写作任务',deviceId:handle.bindingId})
    await edit('tickets',{title:'新的写作任务',acceptance:'核对',dispatch:{botId:bot.id,botRevision:bot.revision}})
    await server.stop()
    server=createServer({home,port:0})
    expect((await client('identity')).projectId).toBe(p.id)
    expect(await poll({sameProjectBindings:false})).toBeNull()
    const job=await poll()
    expect(job).toMatchObject({bindingId:handle.bindingId,projectId:p.id,mcp:[]})
    const key={id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
    for (const bindingId of [undefined,deviceId,uid()]) {
      // An untagged report may only refer to an old, directly bound job.
      const invalid={...key,bindingId}
      await client('start',invalid,403)
      await client('poll',{executing:invalid},bindingId===undefined?404:403)
    }
    // A prior offer does not authorize a detached launch after discovery
    // reports that the Client can no longer isolate working directories.
    expect(await poll({sharedProjects:false})).toBeNull()
    await client('start',key,403)
    expect(await poll()).toMatchObject({id:job.id,bindingId:handle.bindingId,started:false})
    await client('start',key)
    const session={...key,sessionId:uid()}
    await client('report',{...session,status:'running'})
    const progress={...session,seq:1,preview:'正在核对',events:[{type:'message',at:new Date().toISOString()}]}
    await client('progress',{...progress,extra:true},400)
    await client('progress',progress)
    const active=await owner.board(p)
    expect(active.assignments[0].progress.preview).toBe(progress.preview)
    expect(active.workIndex[0].needsCheck).toBeUndefined()
    expect(active.devices.find(d=>d.id===handle.bindingId).online).toBe(true)
    await owner.project(p,'tickets/'+active.tickets[0].id+'/resolve',{operationId:uid(),version:active.tickets[0].version,
      assignmentId:job.id,confirmed:true,reason:'在线任务不应被强制终结'},409)
    await revoke(handle.id)
    expect(await poll({executing:key})).toMatchObject({bindingId:handle.bindingId,stopRequested:true,prompt:''})
    await client('progress',progress,403)
    await client('report',{...session,status:'stopped'})
    expect(await poll()).toBeNull()

    // A private chat can also be running during withdrawal. Its terminal
    // receipt must drain the project queue without publishing a late reply.
    const writer=await command('bots',{name:'校对',instructions:'检查排版',deviceId})
    const chatHandle=await grant((await items()).find(r=>r.id===writer.id))
    await edit('chats/send',{botId:chatHandle.id,botRevision:writer.revision,message:'校对段落'})
    const native={sessions:true,nativeSessions:true}
    const turn=await poll(native)
    const chatKey={bindingId:chatHandle.bindingId,id:turn.id,generation:turn.generation,claimId:uid()}
    await client('start',{...chatKey,...native})
    const sid=uid()
    await client('report',{...chatKey,status:'running',sessionId:sid,sessionMode:'new',resumable:true})
    await revoke(chatHandle.id)
    expect(await poll({...native,executing:chatKey})).toMatchObject({stopRequested:true,prompt:''})
    await client('report',{...chatKey,status:'completed',sessionId:sid,summary:'已撤销的回复'})
    expect((await owner.board(p)).chats[0].status).toBe('failed')
  } finally {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }
})

test('one workspace Client can enroll before project creation and run two isolated ACP sessions',async()=>{
  const root = mkdtempSync(join(tmpdir(),'dubhive-client-enroll-'))
  const server = createServer({home:join(root,'server'),port:0})
  const home=join(root,'client'), workspace=join(home,'workspace'), config=join(root,'config.json')
  const journal=openJournal(home)
  try {
    mkdirSync(workspace)
    writeFileSync(config,JSON.stringify({
      harness:{name:'Local',command:process.execPath,args:[join(import.meta.dir,'client-peer.js'),'resumable']},
      skills:[{id:'style',name:'排版',version:'1',text:'只用简体中文'}],
      mcp:[{id:'docs',name:'文档',tools:['read'],command:process.execPath,args:['--fixed']}],
    }))
    const owner=connection(server)
    await owner.request('setup',{name:'管理员',password:uid()})
    const command=(action,data)=>owner.request('library/'+action,{operationId:uid(),...data})
    const {code}=await command('pair')
    await setup(journal,{server:server.url,name:'本机',code,workspace,config})
    const profile=journal.profile()
    expect(profile.projectId).toBe(WORKSPACE_ID)
    const {client}=connection(server,profile.token)
    const poll=async()=> (await client('poll',{sessions:true,nativeSessions:true,sharedProjects:true})).job
    expect(await poll()).toBeNull()
    const writer=await command('bots',{name:'校对',instructions:'检查排版',deviceId:profile.deviceId,
      skills:[{id:'style',version:'1'}],mcp:[{id:'docs',tools:['read']}]})
    const slots=new Set(), sessions=new Set()
    for (const name of ['新版文档','历史归档']) {
      const p=await owner.request('projects',{name})
      const handle=await command('grant',{resourceId:writer.id,revision:writer.revision,targetId:p.id})
      await owner.project(p,'chats/send',{operationId:uid(),botId:handle.id,botRevision:writer.revision,message:name})
      const job=await poll()
      expect(job).toMatchObject({projectId:p.id,bindingId:handle.bindingId})
      await execute(journal,profile,job)
      const key=localKey(job.bindingId,job.id)
      const {slot}=journal.sharedWorkspace(key)
      const prior=journal.previous(key)
      expect(prior.status).toBe('completed')
      slots.add(slot)
      sessions.add(prior.sessionId)
      const calls=readFileSync(join(home,'workspaces',slot,'calls'),'utf8')
      expect(calls).toContain('只用简体中文')
      expect(calls).toContain(name)
      expect(calls).toContain('"name":"docs"')
      expect((await owner.board(p)).chats[0].status).toBe('completed')
    }
    expect(slots.size).toBe(2)
    expect(sessions.size).toBe(2)
    expect(readFileSync(join(workspace,'calls'),'utf8')).not.toContain('session/prompt')
  } finally {
    journal.close()
    await server.stop()
    rmSync(root,{recursive:true,force:true})
  }
})

test('a single detached Client runs chat, Triage and the chosen ticket in three different ACP workspaces',async()=>{
  const root = mkdtempSync(join(tmpdir(),'dubhive-client-detached-'))
  const server = createServer({home:join(root,'server'),port:0})
  const home=join(root,'client'), workspace=join(root,'original'), config=join(root,'config.json')
  const log=join(root,'trace.jsonl'), answer=join(root,'reply.txt')
  const journal=openJournal(home)
  try {
    mkdirSync(workspace)
    writeFileSync(config,JSON.stringify({
      harness:{name:'Local',command:process.execPath,args:[join(import.meta.dir,'client-peer.js'),'delivery',log,answer]},
    }))
    const owner=connection(server)
    await owner.request('setup',{name:'管理员',password:uid()})
    const post=(path,data)=>owner.request(path,{operationId:uid(),...data})
    const {code}=await post('library/pair')
    await setup(journal,{server:server.url,name:'本机',code,workspace,config})
    const profile=journal.profile()
    const {client}=connection(server,profile.token)
    const poll=async()=> (await client('poll',{sessions:true,nativeSessions:true,sharedProjects:true})).job
    expect(await poll()).toBeNull()
    const create=name=>post('library/bots',{name,instructions:name,deviceId:profile.deviceId,workspaceShared:true})
    const router=await create('自动分流'), writer=await create('文档编辑')
    const run=async reply=>{
      const job=await poll()
      expect(job.bindingId).toBeTruthy()
      expect(job.bindingId).not.toBe(profile.deviceId)
      expect(job.git).toBeUndefined()
      writeFileSync(answer,reply)
      await execute(journal,profile,job)
      expect(journal.previous(localKey(job.bindingId,job.thread.id)).status).toBe('completed')
      return job
    }
    await post('workspace/chats/send',{botId:writer.id,botRevision:1,message:'私人对话内容'})
    const chat=await run('原始私聊')
    await post('workspace/tickets/triage-settings',{mode:'auto',revision:0,botId:router.id,botRevision:1,
      targets:[{kind:'bot',id:writer.id,revision:1}]})
    const ticket=await post('workspace/tickets',{title:'文档整理',acceptance:'列出三点'})
    const route=await run(JSON.stringify({choice:'T1',reason:'由编辑负责'}))
    const task=await run('已完成三项整理')
    expect(chat.id).toStartWith('chat-')
    expect(route.id).toStartWith('route-')
    expect(task.thread.ticketId).toBe(ticket.id)
    for (const job of [route,task]) expect(job.prompt).not.toContain('私人对话内容')
    const board=await owner.request('board?scope=workspace')
    expect(board.tickets.find(t=>t.id===ticket.id).status).toBe('review')
    expect(board.assignments[0].summary).toBe('已完成三项整理')
    const calls=readFileSync(log,'utf8').trim().split('\n').map(row=>JSON.parse(row))
    const opened=calls.filter(row=>row.method==='session/new')
    expect(opened).toHaveLength(3)
    expect(new Set(opened.map(row=>row.sessionId)).size).toBe(3)
    expect(new Set(opened.map(row=>row.params.cwd)).size).toBe(3)
    for (const row of opened) expect(row.params.cwd).toContain('/client/workspaces/')
  } finally {
    journal.close()
    await server.stop()
    rmSync(root,{recursive:true,force:true})
  }
})
