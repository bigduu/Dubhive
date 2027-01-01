import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { openJournal } from '../apps/cli/journal.js'
import { setup, execute } from '../apps/cli/service.js'
import { localKey } from '../apps/cli/shared.js'
import { connection } from './http.js'

test('workspace conversations run before the first project, cold resume and stay private after a project grant', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dubhive-private-chat-'))
  const server = createServer({home:join(root,'server'),port:0})
  const owner = connection(server), peer = connection(server)
  const home = join(root,'client'), workspace = join(root,'source'), config = join(root,'config.json')
  let journal = openJournal(home)
  try {
    mkdirSync(workspace)
    writeFileSync(join(workspace,'source-only'),'secret')
    writeFileSync(config,JSON.stringify({
      harness:{name:'Local',command:process.execPath,args:[join(import.meta.dir,'client-peer.js'),'resumable']},
      skills:[{id:'style',name:'排版',version:'1',text:'只用简体中文'}],
      mcp:[{id:'docs',name:'文档',tools:['read'],command:process.execPath,args:['--fixed']}],
    }))
    await owner.request('setup',{name:'管理员',password:uid()})
    const command = (path,data) => owner.request('library/'+path,{operationId:uid(),...data})
    const chat = (actor,route,data={},status) => actor.request('workspace/chats/'+route,{operationId:uid(),...data},status)
    const index = async actor => (await actor.request('board?hub=personal')).personal
    const {code} = await command('pair')
    await setup(journal,{server:server.url,name:'本机',code,workspace,config})
    const profile = journal.profile()
    const {client} = connection(server,profile.token)
    const poll = async () => (await client('poll',{sessions:true,nativeSessions:true,sharedProjects:true})).job
    expect(await poll()).toBeNull()
    const skill = await command('skills',{name:'摘要',text:'输出三段'})
    const bot = await command('bots',{name:'校对',instructions:'检查排版',deviceId:profile.deviceId,
      projectSkills:[{id:skill.id,revision:1}],skills:[{id:'style',version:'1'}],mcp:[{id:'docs',tools:['read']}]})
    expect((await index(owner))[0]).toMatchObject({projectId:null,bots:[{id:bot.id}],chats:[]})
    const input = {botId:bot.id,botRevision:bot.revision,message:'只在我的工作空间讨论'}
    await chat(owner,'send',{...input,inspect:true},409)
    const {id} = await chat(owner,'send',input)
    const run = async job => {
      await execute(journal,profile,job)
      const key = localKey(job.bindingId,job.thread.id)
      const prior = journal.previous(key)
      expect(prior.status).toBe('completed')
      return prior.sessionId
    }
    const first = await poll()
    expect(first.bindingId).toBeTruthy()
    expect(first.bindingId).not.toBe(profile.deviceId)
    const firstSession = await run(first)
    const folder = job => join(home,'workspaces',journal.sharedWorkspace(localKey(job.bindingId,job.thread.id)).slot)
    const directory = folder(first)
    expect(existsSync(join(directory,'source-only'))).toBe(false)
    const calls = () => readFileSync(join(directory,'calls'),'utf8')
    for (const text of ['只用简体中文','输出三段','"name":"docs"',input.message]) expect(calls()).toContain(text)
    journal.close()
    journal = openJournal(home)
    const [personal] = await index(owner)
    const revision = personal.chats[0].revision
    await chat(owner,'send',{...input,chatId:id,revision,message:'继续上次的讨论'})
    const second = await poll()
    expect(await run(second)).toBe(firstSession)
    expect(calls()).toContain('session/resume')
    expect(calls()).toContain('继续上次的讨论')
    const read = id+'/read'
    expect((await chat(owner,read)).turns[1].sessionMode).toBe('loaded')
    const p = await owner.request('projects',{name:'应用'})
    const grant = await command('grant',{resourceId:bot.id,revision:bot.revision,targetId:p.id})
    expect((await index(owner)).find(c=>c.projectId===p.id).bots[0].workspaceBotId).toBe(bot.id)
    await owner.project(p,'chats/send',{...input,botId:grant.id,message:'仅限项目',operationId:uid()})
    const third = await poll()
    expect(third.bindingId).not.toBe(first.bindingId)
    expect(await run(third)).not.toBe(firstSession)
    expect(folder(third)).not.toBe(directory)
    expect(calls()).not.toContain('仅限项目')
    await owner.project(p,'chats/'+read,{},404)
    const credentials = {name:'同事',password:uid()}
    const person = await owner.request('users',credentials)
    await peer.request('login',credentials)
    await owner.project(p,'grants',{operationId:uid(),subjectType:'user',subjectId:person.id,role:'owner'})
    expect(JSON.stringify(await index(peer))).not.toContain(input.message)
    expect((await index(peer)).some(c=>c.projectId===null)).toBe(false)
    await chat(peer,read,{},404)
    await chat(peer,'send',input,404)
    await chat(peer,'lead',{botId:grant.id},404)
    await chat(peer,'update',{chatId:id,pinned:true},404)
    const ticket = {chatId:id,turnId:first.id,title:'公开摘要',description:'只分享这段文字'}
    await chat(peer,'ticket',{...ticket,confirm:true},404)
    await chat(owner,'ticket',ticket,400)
    const shared = await chat(owner,'ticket',{...ticket,confirm:true})
    const board = await peer.request('board?scope=workspace')
    expect(board.tickets.find(t=>t.id===shared.id)).toMatchObject({title:ticket.title,description:ticket.description})
    expect(JSON.stringify(board)).not.toContain(input.message)
    expect(board.bots).toEqual([])

    // Same agent, same Client and workspace, two users. Each gets a
    // different native session and folder, even after a Client restart.
    const enabled=await command('bots',{...bot,allowChat:true})
    const peerMessage='只在同事自己的独立对话中讨论'
    const peerChat=await chat(peer,'send',{...input,message:peerMessage})
    const fourth=await poll()
    expect(fourth.bindingId).toBe(first.bindingId)
    expect(fourth.thread.id).not.toBe(first.thread.id)
    const peerSession=await run(fourth)
    expect(peerSession).not.toBe(firstSession)
    expect(folder(fourth)).not.toBe(directory)
    expect(calls()).not.toContain(peerMessage)
    await chat(owner,peerChat.id+'/read',{},404)
    journal.close()
    journal=openJournal(home)
    const [context]=await index(peer)
    expect(context.chats[0].id).toBe(peerChat.id)
    await chat(peer,'send',{...input,message:'仅续接同事本人',chatId:peerChat.id,revision:context.chats[0].revision})
    const next=await poll()
    expect(next.prompt).toBe('仅续接同事本人')
    expect(await run(next)).toBe(peerSession)
    expect(folder(next)).toBe(folder(fourth))
    await command('bots',{...enabled,allowChat:false})
    expect((await index(peer))[0].chats[0].canSend).toBe(false)
    expect((await index(owner))[0].chats[0].canSend).toBe(true)
  } finally {
    journal.close()
    await server.stop()
    rmSync(root,{recursive:true,force:true})
  }
},20000)

test('model selection and bot revision are enforced even while the private Client holds a claim', async () => {
  const home = mkdtempSync(join(tmpdir(),'dubhive-chat-claim-'))
  const server = createServer({home,port:0})
  const owner = connection(server)
  try {
    await owner.request('setup',{name:'管理员',password:uid()})
    const command = (path,data) => owner.request(path,{operationId:uid(),...data})
    const {code} = await command('library/pair')
    const {deviceId,token} = await owner.client('register',{code,name:'专用设备',harness:'ACP',workspace:'个人'})
    const {client} = connection(server,token)
    const native = {sessions:true,nativeSessions:true,sharedProjects:true}
    const poll = async data => (await client('poll',{...native,...data})).job
    await poll()
    const bot = await command('library/bots',{name:'研究员',deviceId,instructions:'梳理问题',modelId:'specific-model'})
    const {id} = await command('workspace/chats/send',{botId:bot.id,botRevision:bot.revision,message:'仅供本人阅读'})
    expect(await poll()).toBeNull()
    const job = await poll({models:true})
    expect(job.modelId).toBe('specific-model')
    const claim = {id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
    await client('start',{...native,...claim},409)
    await client('start',{...native,...claim,modelId:job.modelId})
    await command('library/bots',{...bot,instructions:'更新后的指令'})
    const stopped = await poll({models:true,executing:claim})
    expect(stopped).toMatchObject({stopRequested:true,prompt:'',skills:[],mcp:[]})
    await client('report',{...claim,status:'stopped'})
    const {turns} = await owner.request('workspace/chats/'+id+'/read',{})
    expect(turns[0].status).toBe('failed')
    expect(await poll({models:true})).toBeNull()
  } finally {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }
})
