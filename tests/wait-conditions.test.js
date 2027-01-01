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
    ...(git && { git:{ repository:'source', base:'a'.repeat(40), check:'bun test',
      ...(git==='publish' && {publish:{repo:'demo/repo',prefix:'ci/',transport:'ssh'}}) } }),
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

async function repairFixture(withReview = false,projectLink = false) {
  const f = await fixture(projectLink==='publish'?'publish':true)
  const steps = [{...f.dispatch,mode:'write',name:'开发',reviewRequired:withReview}]
  if (withReview) steps.push({...f.dispatch,mode:'test',name:'QA',onFailure:0})
  const plan = await f.post('workflows',{ name:'修复',steps })
  const ticket = await f.ticket('修正边界')
  await f.post(route(ticket,'dispatch'),{version:ticket.version,workflowId:plan.id,workflowRevision:plan.revision})
  const sessionId = crypto.randomUUID()
  async function deliver(job,head) {
    const key = { id:job.id, generation:job.generation, claimId:crypto.randomUUID() }
    await f.client('start',{ ...key,...f.native })
    const session = { ...key,sessionId:job.git.mode === "write" ? sessionId : crypto.randomUUID() }
    await f.client('report',{ ...session,status:'running',sessionMode:job.thread.previousId?'loaded':'new',resumable:true })
    const git = job.git.mode === 'write' ? {head,ref:'refs/heads/dubhive/'+job.git.runId+'/'+job.id} :
      {head,ref:null,check:{name:'bun test',exitCode:0,durationMs:10,output:'pass'}}
    await f.client('report',{ ...session,status:'completed',git,summary:'交付' })
  }
  const first = await f.poll()
  const sha = 'b'.repeat(40)
  async function approve(job) {
    const [pending] = (await f.board()).tickets
    return f.post(route(ticket,'review'),{ version:pending.version,assignmentId:job.id,decision:'approve' })
  }
  await deliver(first,sha)
  if (withReview) {
    await approve(first)
    await deliver(await f.poll(),sha)
  }
  const [review] = (await f.board()).tickets
  const link=projectLink && await f.post('connections',{action:'create',name:'源仓库',kind:'github',
    repo:'demo/repo',workflow:'.github/workflows/test.yml',alias:'source',prefix:'ci/'})
  const auto=projectLink==='publish'
  if(auto) await f.post('repositories',{alias:'source',name:'主仓库',branch:'main',base:'a'.repeat(40),
    deviceIds:[(await f.board()).devices[0].id],revision:0})
  const {id,token} = await f.wait(review,{ kind:'ci',ciMode:'repair',sha,...(link&&{connectionId:link.id}),...(auto && {publishRevision:1}) })
  if(link) expect(token).toBeUndefined()
  const hook = connection(f.server,link?link.token:token)
  const send = (input,status) => hook.request(link?'links/'+link.id:'hooks/'+id,input,status)
  const failure = {eventId:'github:1:1',sha,status:'failure',runUrl:'https://github.com/demo/repo/actions/runs/1'}
  async function accept(status,stage = false) {
    const [latest] = (await f.board()).tickets
    return f.post(route(ticket,'review'),{version:latest.version,assignmentId:latest.assignmentId,decision:'accept',
      ...(stage && {stageTarget:{lane:'accepted'}})},status)
  }
  return Object.assign(f,{first,ticket,deliver,id,send,failure,accept,approve})
}

test('CI failure resumes the author once and only a green repaired SHA releases manual acceptance',async()=>{
  await using f = await repairFixture()
  const {send,failure,id,ticket} = f
  await f.accept(409)
  await f.accept(409,true)
  await send({...failure,runUrl:'https://example.org'},400)
  await send({...failure,instruction:'覆盖'},400)
  await send(failure)
  expect((await f.rule(id)).runs[0]).toMatchObject({runUrl:failure.runUrl,sha:failure.sha})
  await f.restart()
  expect((await send(failure)).duplicate).toBe(true)
  await send({...failure,eventId:'overlap',status:'success'},409)
  const next = await f.poll()
  expect(next.thread.previousId).toBe(f.first.id)
  expect(next.git.input).toBe(failure.sha)
  const sha = 'c'.repeat(40)
  await f.deliver(next,sha)
  expect(await f.rule(id)).toMatchObject({phase:'checking',sha,repairs:1,status:'waiting'})
  const blocked = await f.board()
  expect(blocked.ciBlocked[ticket.id]).toBe(true)
  expect(blocked.reviews).toHaveLength(0)
  expect(blocked.assignments.at(-1).workflow.reworks).toBe(1)
  const notifications = (await f.owner.request('notifications',{action:'list'})).rows
  expect(notifications.some(n=>n.kind==='review'&&n.targetId===next.id)).toBe(false)
  await f.accept(409)
  expect((await send(failure)).duplicate).toBe(true)
  await send({...failure,eventId:'stale',status:'success'},409)
  const green = {sha,status:'success',eventId:'github:2:1'}
  await send(green)
  expect((await send(green)).duplicate).toBe(true)
  const board = await f.board()
  expect(board.assignments).toHaveLength(2)
  expect(board.tickets[0].status).toBe('review')
  expect(board.ciBlocked[ticket.id]).toBeUndefined()
  expect(board.reviews).toHaveLength(1)
  expect(await f.poll()).toBeNull()
  await f.accept()
})

test('unchanged CI repair stops for human intervention and explicitly cancelling releases the gate',async()=>{
  await using f = await repairFixture()
  await f.send(f.failure)
  await f.deliver(await f.poll(),f.failure.sha)
  const rule = await f.rule(f.id)
  expect(rule.status).toBe('attention')
  await f.accept(409)
  await f.post('automations/'+f.id+'/cancel',{revision:rule.revision})
  await f.accept()
})

test('CI repair stops after two automatic returns across distinct commits',async()=>{
  await using f = await repairFixture()
  await f.send(f.failure)
  for(const letter of ['c','d']){
    const sha = letter.repeat(40)
    await f.deliver(await f.poll(),sha)
    await f.send({sha,status:'failure',eventId:letter})
  }
  expect((await f.rule(f.id)).status).toBe('attention')
  expect(await f.poll()).toBeNull()
  await f.accept(409)
})

test('early green for the replacement commit survives restart without skipping human Review or QA',async()=>{
  await using f = await repairFixture(true)
  await f.send(f.failure)
  const writer = await f.poll()
  const sha = 'c'.repeat(40)
  await f.deliver(writer,sha)
  const green = {eventId:'github:2:1',sha,status:'success'}
  await f.send({...green,sha:'d'.repeat(40)},409)
  expect((await f.send(green)).status).toBe('waiting')
  await f.restart()
  expect((await f.send(green)).duplicate).toBe(true)
  expect((await f.board()).reviews[0].pendingReview).toBe(true)
  await f.accept(409)
  expect(await f.poll()).toBeNull()
  await f.approve(writer)
  const qa = await f.poll()
  expect(qa.git.mode).toBe('test')
  expect(qa.git.input).toBe(sha)
  expect((await f.rule(f.id)).status).toBe('waiting')
  await f.deliver(qa,sha)
  expect(await f.rule(f.id)).toMatchObject({status:'fired',sha,ciStatus:'success'})
  expect((await f.board()).tickets[0].status).toBe('review')
  await f.accept()
})

test('project GitHub callbacks require the bound branch, workflow and commit, then route revisions and PRs',async()=>{
  await using f=await repairFixture(false,true)
  const event={...f.failure,repo:'demo/repo',branch:'ci/'+f.first.git.runId,workflow:'.github/workflows/test.yml'}
  for(const change of [{repo:'demo/else'},{branch:'ci/other'},{workflow:'other'},{sha:'0'.repeat(40)}])
    await f.send({...event,...change},409)
  await f.send(event)
  const next=await f.poll()
  expect(next.thread.previousId).toBe(f.first.id)
  const sha='d'.repeat(40)
  await f.deliver(next,sha)
  await f.restart()
  expect((await f.send(event)).duplicate).toBe(true)
  const read=await f.post('connections',{action:'create',kind:'read',name:'发布查验'})
  const lookup=async()=>(await connection(f.server,read.token).request('links/'+read.id,{action:'get',ticketId:f.ticket.id})).tickets[0]
  const ci=(await lookup()).ci
  expect(ci).toMatchObject({repo:event.repo,branch:event.branch,sha,alias:'source'})
  const {publish}=await import('../apps/manage/publish.js')
  const args={mirror:'/tmp/test',repo:ci.repo,branch:ci.branch,sha}
  const calls=[]
  const run=(file,argv)=>{calls.push(argv);return argv.includes('rev-parse')?sha:'https://github.com/demo/repo.git'}
  expect(()=>publish(ci,{...args,sha:'a'.repeat(40)},run)).toThrow()
  expect(calls).toHaveLength(0)
  publish(ci,args,run)
  expect(calls.at(-1).at(-1)).toBe(sha+':refs/heads/'+ci.branch)
  await f.send({...event,eventId:'github:2:1',sha,status:'success'})
  expect((await lookup()).ci).toBeUndefined()
  const pull={type:'pull_request',repo:event.repo,branch:event.branch,eventId:'pr:12',number:12,updated:Date.now(),sha,state:'open'}
  await f.send(pull)
  await f.send({...pull,eventId:'pr:13',state:'merged',updated:pull.updated+1})
  expect((await f.board()).pulls[0]).toMatchObject({ticketId:f.ticket.id,state:'merged',sha})
  expect((await f.board()).tickets[0].status).toBe('review')
  await f.accept()
})

test('publication is scoped to one pending SHA and only resumes when the repaired delivery passes QA',async()=>{
  await using f=await repairFixture(true,'publish')
  const request=async()=> (await f.client('poll',{...f.native,canPublish:true})).publication
  const first=await request()
  expect(first.sha).toBe(f.failure.sha)
  await f.client('publication',{...first,status:'published'})
  expect(await request()).toBeUndefined()
  const event={...f.failure,repo:first.repo,branch:first.branch,workflow:'.github/workflows/test.yml'}
  await f.send(event)
  const next=await f.poll()
  const sha='e'.repeat(40)
  await f.deliver(next,sha)
  expect(await request()).toBeUndefined()
  await f.approve(next)
  await f.deliver(await f.poll(),sha)
  await f.restart()
  const repair=await request()
  expect(repair).toMatchObject({sha,branch:first.branch,assignmentId:next.id})
  await f.client('publication',{...first,status:'published'},409)
  await f.client('publication',{...repair,status:'published'})
  await f.accept(409)
  await f.send({...event,eventId:'github:4:1',sha,status:'success'})
  await f.accept()
})
