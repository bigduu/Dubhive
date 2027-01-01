import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const native = { sessions:true, nativeSessions:true }
async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-chat-'))
  let server = createServer({ home, port:0 })
  const site = { get url() { return server.url } }
  const owner = connection(site), other = connection(site)
  await owner.request('setup',{ name:'负责人', password:crypto.randomUUID() })
  const project = await owner.request('projects',{ name:'产品' })
  const api = user => (route, data = {}, status) =>
    user.project(project,route,{ operationId:crypto.randomUUID(), ...data },status)
  const credentials = { name:'项目协作者', password:crypto.randomUUID() }
  const member = await owner.request('users',credentials)
  await other.request('login',credentials)
  const post = api(owner), send = api(other)
  const grant = role => post('grants',{ subjectType:'user',subjectId:member.id,role })
  await grant('dispatcher')
  const { code } = await post('pair')
  const { token, deviceId } = await connection(site).client('register',{ name:'本地',code,workspace:'产品',harness:'ACP' })
  const bot = await post('bots',{ name:'项目助手',deviceId,instructions:'给出建议' })
  const ref = { botId:bot.id,botRevision:bot.revision }
  const { client } = connection(site,token)
  const poll = async () => (await client('poll',native)).job
  async function start(job, sid = crypto.randomUUID()) {
    const key = { id:job.id, generation:job.generation, claimId:crypto.randomUUID() }
    await client('start',{ ...key,...native })
    const run = { ...key,sessionId:sid }
    const binding = { ...run,status:'running',resumable:true,sessionMode:job.thread.previousId?'loaded':'new' }
    if (job.thread.previousId) await client('report',{ ...binding,sessionId:'wrong' },409)
    await client('report',binding)
    return { run, complete:summary => client('report',{ ...run,status:'completed',summary }) }
  }
  return { post,send,ref,grant,bot,client,poll,start,board:()=>owner.board(project), theirs:()=>other.board(project),
    async restart() { await server.stop(); server = createServer({ home,port:0 }) },
    async [Symbol.asyncDispose]() { await server.stop(); rmSync(home,{ recursive:true,force:true }) } }
}

test('private chat metadata, tool events and replies stay scoped even from project admins, only confirmed fields become public',async()=>{
  await using f = await setup()
  const { send,post,ref } = f
  await send('chats/lead',{ botId:ref.botId })
  const first = { ...ref,message:'只有协作者本人能看到',operationId:'once' }
  const chat = await send('chats/send',first)
  expect(await send('chats/send',first)).toEqual(chat)
  const path = 'chats/'+chat.id+'/read'
  expect((await f.board()).leadBotId).toBeNull()
  expect((await f.theirs()).leadBotId).toBe(ref.botId)
  await post(path,{},404)
  await post('chats/update',{ chatId:chat.id,pinned:true,revision:1 },404)
  await post('chats/send',{ ...first,message:'负责人自己的草稿' })
  const job = await f.poll()
  expect(job.prompt).toContain(first.message)
  const { run,complete } = await f.start(job)
  await f.client('progress',{ ...run,seq:1,preview:'私聊预览',events:[{ type:'message',at:new Date().toISOString() }] })
  expect((await send(path)).turns[0].progress.preview).toBe('私聊预览')
  const admin = await f.board()
  expect(admin.tickets).toEqual([])
  expect(admin.assignments).toEqual([])
  expect(admin.chats).toHaveLength(1)
  expect(JSON.stringify(admin)).not.toMatch(/只有协作者|私聊预览/)
  await complete('私人回复')
  await complete('私人回复')
  const share = { chatId:chat.id,turnId:job.id,title:'公开计划',description:'仅分享这一段',acceptance:'确认',confirm:true }
  await send('chats/ticket',{ ...share,confirm:false },400)
  await post('chats/ticket',share,404)
  const created = await send('chats/ticket',share)
  await send('chats/ticket',share,409)
  expect((await send(path)).turns[0].ticketId).toBe(created.id)
  const state = await f.board()
  expect(state.tickets).toHaveLength(1)
  expect(state.tickets[0]).toMatchObject({ id:created.id,title:share.title,description:share.description })
  expect(JSON.stringify(state)).not.toMatch(/只有协作者|私聊预览|私人回复/)
  expect(JSON.stringify(await f.theirs())).not.toContain('负责人自己的草稿')
})

test('native chat survives server restart with no transcript replay, stale sends and duplicate shares rejected',async()=>{
  await using f = await setup()
  const { post,ref } = f
  await post('tickets',{ title:'巡检专属上下文' })
  const { id:chatId } = await post('chats/send',{ ...ref,message:'私密首问' })
  const first = await f.poll()
  expect(first.prompt).not.toContain('巡检专属上下文')
  const { run,complete } = await f.start(first)
  await complete('第一份私密回复')
  await f.restart()
  const [chat] = (await f.board()).chats
  const data = { ...ref,chatId,message:'接着分析',revision:chat.revision,inspect:true }
  await post('chats/send',data)
  await post('chats/send',data,409)
  const next = await f.poll()
  expect(next.thread).toMatchObject({ id:first.id, previousId:first.id })
  expect(next.prompt).toContain('巡检专属上下文')
  expect(next.prompt).not.toMatch(/私密首问|第一份私密回复/)
  await (await f.start(next,run.sessionId)).complete('续接完毕')
  const path = 'chats/'+chatId+'/read'
  const { turns } = await post(path)
  expect(turns[1].sessionMode).toBe('loaded')
  expect(JSON.stringify(turns)).not.toContain(run.sessionId)
  await post('chats/update',{ chatId,revision:(await f.board()).chats[0].revision,archived:true })
  const [archived] = (await f.board()).chats
  expect(archived.archived).toBe(true)
  await post('chats/send',{ ...data,revision:archived.revision },409)
})

test('private turns cannot bypass device queue or revive after permission loss',async()=>{
  await using f = await setup()
  const { send,ref,post } = f
  await send('chats/send',{ ...ref,message:'暂停前' })
  const job = await f.poll()
  const { complete } = await f.start(job)
  await post('tickets',{ title:'排队的任务',acceptance:'完成',dispatch:ref })
  expect((await f.poll()).id).toBe(job.id)
  const task = (await f.board()).assignments[0]
  await f.client('start',{ id:task.id,generation:1,claimId:crypto.randomUUID(),...native },409)
  await f.grant('viewer')
  await send('chats/'+job.thread.ticketId+'/read',{},403)
  await f.grant('dispatcher')
  expect(await f.poll()).toMatchObject({ stopRequested:true,prompt:'' })
  await complete('已撤权的回复')
  expect((await f.theirs()).chats[0].status).toBe('failed')
  expect((await f.poll()).id).toBe(task.id)
  await send('chats/send',{ ...ref,message:'待撤权' })
  await post('bots',{ ...f.bot,access:{ mode:'private',memberIds:[] } })
  expect((await f.theirs()).chats.every(c=>c.status==='failed')).toBe(true)
  await send('chats/send',{ ...ref,botRevision:2,message:'禁止' },403)
})

test('a project lead ceases to be offered when invocation rights change', async () => {
  await using f = await setup()
  await f.send('chats/lead', { botId:f.bot.id })
  expect((await f.theirs()).leadBotId).toBe(f.bot.id)
  await f.post('bots', { ...f.bot, access:{ mode:'private', memberIds:[] } })
  expect((await f.theirs()).leadBotId).toBeNull()
  await f.send('chats/lead', { botId:f.bot.id },403)
  await f.post('chats/lead', { botId:f.bot.id })
  expect((await f.board()).leadBotId).toBe(f.bot.id)
})
