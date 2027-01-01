import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const deadline = () => new Date(Date.now() + 3600000).toISOString()
const route = (ticket, action) => 'tickets/' + ticket.id + '/' + action

async function fixture(git = false) {
  const home = mkdtempSync(join(tmpdir(),'dubhive-wait-'))
  let app = createServer({ home, port:0 })
  const server = { get url() { return app.url } }
  const owner = connection(server)
  await owner.request('setup',{ name:'项目负责人', password:crypto.randomUUID() })
  const project = await owner.request('projects',{ name:'等待条件' })
  const request = user => (path, body = {}, status) =>
    user.project(project,path,{ operationId:crypto.randomUUID(), ...body },status)
  const post = request(owner)
  const board = () => owner.board(project)
  const { code } = await post('pair')
  const { deviceId, token } = await connection(server).client('register',{
    code, name:'本机', workspace:'工作区', harness:'ACP',
    ...(git && { git:{ repository:'source', base:'a'.repeat(40), check:'bun test' } }),
  })
  const bot = await post('bots',{ name:'开发', instructions:'按验收标准交付', deviceId })
  const dispatch = { botId:bot.id, botRevision:bot.revision }
  const ticket = (title, parent) => post('tickets',{ title, parentId:parent?.id, acceptance:'提交记录' })
  const wait = (ticket, data, status) => post('automations',{
    ticketId:ticket.id, version:ticket.version, deadline:deadline(),
    ...(ticket.status === 'review' ? { instruction:'继续核对' } : { dispatch }), ...data,
  },status)
  const rule = async id => (await board()).automations.find(r => r.id === id)
  const { client } = connection(server,token)
  const native = { sessions:true, nativeSessions:true }
  const poll = async () => (await client('poll',native)).job
  return { post, board, ticket, wait, rule, owner, server, request, dispatch, client, native, poll,
    async accept(t) {
      await post(route(t,'submit'),{ version:t.version, summary:'已完成' })
      const current = (await board()).tickets.find(item => item.id === t.id)
      await post(route(t,'review'),{ version:current.version, decision:'accept', note:'通过' })
    },
    async restart() { await app.stop(); app = createServer({ home,port:0 }) },
    async [Symbol.asyncDispose]() { await app.stop(); rmSync(home,{ recursive:true, force:true }) },
  }
}

test('direct children added after configuration join the wait, grandchildren do not, and the parent is dispatched once',async()=>{
  await using f = await fixture()
  const parent = await f.ticket('发布')
  await f.wait(parent,{ kind:'children' },409)
  const first = await f.ticket('开发',parent)
  const { id } = await f.wait(parent,{ kind:'children' })
  const second = await f.ticket('测试',parent)
  await f.ticket('孙工单',second)
  await f.accept(first)
  await f.restart()
  expect((await f.rule(id)).status).toBe('waiting')
  expect(await f.poll()).toBeNull()
  await f.accept(second)
  expect((await f.rule(id)).status).toBe('fired')
  expect((await f.poll()).thread.ticketId).toBe(parent.id)
  const results = (await f.board()).assignments.filter(a => a.ticketId === parent.id)
  expect(results).toHaveLength(1)
})

test('removing even a newly added child or editing the waiting parent requires human attention',async()=>{
  await using f = await fixture()
  const parent = await f.ticket('交付')
  const child = await f.ticket('实现',parent)
  const first = await f.wait(parent,{ kind:'children' })
  const another = await f.ticket('补充验证',parent)
  await f.post(route(another,'edit'),{ version:another.version, parentId:null })
  await f.accept(child)
  expect((await f.rule(first.id)).status).toBe('attention')
  expect(await f.poll()).toBeNull()

  const draft = await f.ticket('未定稿')
  const part = await f.ticket('确认内容',draft)
  const second = await f.wait(draft,{ kind:'children' })
  await f.post(route(draft,'edit'),{ version:draft.version, title:'已修改需求' })
  await f.accept(part)
  expect((await f.rule(second.id)).status).toBe('attention')
  expect(await f.poll()).toBeNull()
})

test('reply waits match the designated commenter, ticket, parent comment and post-configuration cursor',async()=>{
  await using f = await fixture()
  const member = { name:'审查人',password:crypto.randomUUID() }
  const { id:memberId } = await f.owner.request('users',member)
  const actor = connection(f.server)
  const ticket = await f.ticket('确认交付')
  const other = await f.ticket('其他事项')
  const ask = t => f.post(route(t,'comment'),{ version:t.version, body:'请确认' })
  const question = await ask(ticket)
  const expected = { kind:'reply', memberId, commentId:question.id }
  const grant = role => f.post('grants',{ subjectType:'user', subjectId:memberId, role })
  await grant('viewer')
  await f.wait(ticket,expected,409)
  await grant('reviewer')
  await actor.request('login',member)
  const comment = (send, t, replyTo) => send(route(t,'comment'),{ version:t.version, body:'已确认', replyTo })
  const send = f.request(actor)
  await comment(send,ticket,question.id)
  await f.wait(ticket,{ ...expected, commentId:(await ask(other)).id },409)
  const { id } = await f.wait(ticket,expected)
  await comment(f.post,ticket,question.id)
  await comment(send,ticket)
  await comment(send,other)
  expect((await f.rule(id)).status).toBe('waiting')
  expect(await f.poll()).toBeNull()
  await comment(send,ticket,question.id)
  expect((await f.rule(id)).status).toBe('fired')
  await comment(send,(await f.board()).tickets.find(t => t.id === ticket.id),question.id)
  expect((await f.board()).assignments).toHaveLength(1)

  const fresh = await f.ticket('等待首条评论')
  const noParent = await f.wait(fresh,{ kind:'reply',memberId })
  await comment(send,fresh)
  expect((await f.rule(noParent.id)).status).toBe('fired')

  const suspended = await f.wait(other,{ kind:'reply',memberId })
  await grant('viewer')
  await grant('reviewer')
  await comment(send,other)
  expect((await f.rule(suspended.id)).status).toBe('attention')
})

test('CI binds the reviewed head and resumes the original writer after QA, never an unapproved receipt',async()=>{
  await using f = await fixture(true)
  const plan = await f.post('workflows',{ name:'开发并测试',steps:[
    { ...f.dispatch, mode:'write',name:'开发',reviewRequired:true }, { ...f.dispatch, mode:'test',name:'QA' },
  ] })
  const ticket = await f.ticket('交付')
  await f.post(route(ticket,'dispatch'),{ version:ticket.version, workflowId:plan.id, workflowRevision:plan.revision })
  const sha = 'b'.repeat(40)
  async function complete(job) {
    const key = { id:job.id, generation:job.generation, claimId:crypto.randomUUID() }
    await f.client('start',{ ...key,...f.native })
    const session = { ...key,sessionId:crypto.randomUUID() }
    await f.client('report',{ ...session,status:'running',sessionMode:'new',resumable:true })
    const git = job.git.mode === 'write' ? { head:sha,ref:'refs/heads/dubhive/'+job.git.runId+'/'+job.id } :
      { head:sha,ref:null,check:{ name:'bun test',exitCode:0,durationMs:12,output:'ok' } }
    await f.client('report',{ ...session,status:'completed',git,summary:'完成' })
  }
  const writer = await f.poll()
  await complete(writer)
  const [pending] = (await f.board()).tickets
  await f.wait(pending,{ kind:'ci',sha },409)
  await f.post(route(ticket,'review'),{ version:pending.version, assignmentId:writer.id, decision:'approve' })
  const qa = await f.poll()
  await complete(qa)
  const [review] = (await f.board()).tickets
  await f.wait(review,{ kind:'ci',sha:'c'.repeat(40) },409)
  const failed = await f.wait(review,{ kind:'ci',sha })
  const failedHook = connection(f.server,failed.token)
  const failure = { eventId:'check-41',sha,status:'failure' }
  await failedHook.request('hooks/'+failed.id,failure)
  await failedHook.request('hooks/'+failed.id,failure)
  expect((await f.rule(failed.id)).status).toBe('attention')
  expect(await f.poll()).toBeNull()
  expect((await f.board()).assignments).toHaveLength(2)

  const { id,token } = await f.wait(review,{ kind:'ci',sha })
  expect(await f.rule(id)).toMatchObject({ status:'waiting',sha,assignmentId:writer.id })
  const hook = connection(f.server,token)
  const event = { eventId:'check-42',sha,status:'success' }
  await hook.request('hooks/'+id,{ ...event,eventId:'old',sha:'c'.repeat(40) },409)
  expect(await f.poll()).toBeNull()
  await hook.request('hooks/'+id,event)
  await hook.request('hooks/'+id,event)
  expect((await f.rule(id)).status).toBe('fired')
  const next = await f.poll()
  expect(next.thread.previousId).toBe(writer.id)
  expect(next.git.input).toBe(sha)
  expect((await f.board()).assignments).toHaveLength(3)
})
