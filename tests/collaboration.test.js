import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const native = { sessions:true, nativeSessions:true }
async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-assist-'))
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
  return { site,post,send,ref,grant,bot,deviceId,other,owner,project,client,poll,start,board:()=>owner.board(project), theirs:()=>other.board(project),
    async restart() { await server.stop(); server = createServer({ home,port:0 }) },
    async [Symbol.asyncDispose]() { await server.stop(); rmSync(home,{ recursive:true,force:true }) } }
}

test('public @agent assistance has its own native turn and never advances or replaces the ticket',async()=>{
  await using f = await setup()
  const t = await f.post('tickets',{title:'排查渲染异常',acceptance:'保留状态'})
  const data = {ticketId:t.id,version:t.version,...f.ref,body:'@项目助手 你怎么看？',confirm:true,operationId:'ask'}
  await f.send('collaboration/ask',{...data,confirm:false},400)
  const request = await f.send('collaboration/ask',data)
  expect(await f.send('collaboration/ask',data)).toEqual(request)
  expect((await f.board()).assists[0].status).toBe('queued')
  const job = await f.poll()
  expect(job.prompt).toContain(t.title)
  expect(job.retainSession).toBe(false)
  await f.send('chats/'+job.thread.ticketId+'/read',{},404)
  const {complete,run}=await f.start(job)
  expect((await f.theirs()).assists[0].status).toBe('running')
  await f.restart()
  await complete('复核附件大小显示')
  await complete('复核附件大小显示')
  const b=await f.board()
  expect(b.activity.filter(a=>a.replyTo===request.id)).toEqual([
    expect.objectContaining({body:'复核附件大小显示',botId:f.bot.id,actorId:null})])
  expect(b.tickets[0]).toMatchObject({id:t.id,version:t.version,status:'backlog'})
  expect(b.assignments.length+b.assists.length+b.chats.length).toBe(0)
  expect(JSON.stringify(await f.theirs())).not.toContain(run.sessionId)
  expect((await f.other.request('notifications',{action:'list'})).rows[0].kind).toBe('reply')
})

test('quick actions have isolated visibility and pinned targets, stale and unauthorized requests roll back',async()=>{
  await using f=await setup()
  const t=await f.post('tickets',{title:'显示异常',acceptance:'已有工单',dispatch:f.ref})
  const spec={...f.ref,name:'分析根因',prompt:'私有指引',visibility:'private'}
  await f.send('collaboration/actions',{...spec,visibility:'project'},403)
  const q=await f.send('collaboration/actions',spec)
  const request = {ticketId:t.id,version:t.version,actionId:q.id,actionRevision:q.revision,confirm:true}
  await f.post('collaboration/ask',request,404)
  await f.send('collaboration/ask',{...request,actionRevision:0},409)
  await f.send('collaboration/ask',request)
  expect((await f.theirs()).quickActions[0].uses).toBe(1)
  expect((await f.board()).quickActions).toHaveLength(0)
  expect(JSON.stringify(await f.board())).not.toContain(spec.prompt)
  const job=await f.poll()
  expect(job.id).toBe(t.assignmentId)
  await (await f.start(job)).complete('主交付')
  const helper=await f.poll()
  expect(helper.prompt).toContain(spec.prompt)
  const {complete}=await f.start(helper)
  await f.grant('viewer')
  await complete('撤权后的回复')
  const b=await f.board()
  expect(JSON.stringify(b)).not.toContain('撤权后的回复')
  expect(b.tickets[0]).toMatchObject({assignmentId:t.assignmentId,status:'review'})
  expect(b.assignments).toHaveLength(1)
  await f.send('collaboration/ask',request,403)
  await f.grant('dispatcher')
  await f.send('collaboration/actions',{id:q.id,revision:1,archived:true})
  await f.send('collaboration/ask',{...request,actionRevision:2,version:b.tickets[0].version},409)
})

test('squad assignments require a named leader and a distinct roster, preserving the frozen team on continuation',async()=>{
  await using f=await setup()
  const member=await f.post('bots',{name:'文案',instructions:'测试',deviceId:f.deviceId})
  const record = {name:'产品小队',leader:f.ref,members:[{botId:member.id,botRevision:member.revision,role:'文案整理'}]}
  await f.send('collaboration/squads',record,403)
  await f.post('collaboration/squads',{...record,members:[{...f.ref,role:'重复'}]},400)
  const s=await f.post('collaboration/squads',record)
  const ref={squadId:s.id,squadRevision:s.revision}
  const q=await f.post('collaboration/actions',{...ref,name:'核对',prompt:'编写摘要',visibility:'project'})
  const t=await f.post('tickets',{title:'项目验收',acceptance:'给出报告'})
  const call={...ref,ticketId:t.id,version:t.version,confirm:true}
  await f.send('collaboration/assign',{...call,squadRevision:0},409)
  const a=await f.send('collaboration/assign',call)
  const first=await f.poll()
  expect(first.id).toBe(a.id)
  expect(first.prompt).toContain('文案整理')
  const {complete}=await f.start(first)
  await complete('已交付')
  const b=await f.board()
  expect(b.assignments[0]).toMatchObject({squad:s,botId:f.ref.botId})
  expect(b.assignments).toHaveLength(1)
  const review=b.tickets[0]
  await f.send('collaboration/ask',{ticketId:t.id,version:review.version,actionId:q.id,actionRevision:q.revision,confirm:true})
  const help=await f.poll()
  expect(help.prompt).toContain('文案整理')
  expect(help.prompt).toContain('已交付')
  await (await f.start(help)).complete('摘要')
  await f.post('collaboration/squads',{id:s.id,revision:1,archived:true})
  await f.send('collaboration/ask',{ticketId:t.id,version:review.version,actionId:q.id,actionRevision:q.revision,confirm:true},409)
  await f.send('tickets/'+t.id+'/continue',{version:review.version,assignmentId:a.id,instruction:'补充细节'})
  expect((await f.board()).assignments.at(-1).squad).toEqual(s)
  expect((await f.poll()).thread.previousId).toBe(a.id)
})

test('project concurrency rechecks competing Client claims, model pins apply to chat', async()=>{
  await using f = await setup()
  const { code } = await f.post('pair')
  const { token, deviceId } = await connection(f.site).client('register',{ name:'第二台',code,workspace:'产品',harness:'ACP' })
  const { client }=connection(f.site,token)
  const input={name:'指定模型',deviceId,instructions:'回答问题'}
  await f.post('bots',{...input,modelId:'bad model'},400)
  const bot=await f.post('bots',{...input,modelId:'sample'})
  const ref={botId:bot.id,botRevision:bot.revision}
  await f.send('capacity',{revision:0,max:1},403)
  await f.post('capacity',{revision:0,max:0},400)
  await f.post('capacity',{revision:0,max:1})
  await f.post('capacity',{revision:0,max:2},409)
  await f.post('chats/send',{...f.ref,message:'先执行'})
  await f.post('chats/send',{...ref,message:'稍后执行'})
  const poll=async()=> (await client('poll',{...native,models:true})).job
  expect((await client('poll',native)).job).toBeNull()
  const job=await poll()
  expect(job.modelId).toBe('sample')
  const request={...native,id:job.id,generation:job.generation,claimId:crypto.randomUUID()}
  await client('start',request,409)
  const first=await f.start(await f.poll())
  expect(await poll()).toBeNull()
  const key={...request,modelId:'sample'}
  await client('start',key,409)
  await first.complete('完成')
  expect((await poll()).id).toBe(job.id)
  await client('start',key)
  await client('start',key)
  expect((await poll()).started).toBe(true)
  expect((await poll()).modelId).toBe("sample")
  await f.post('chats/send',{...f.ref,message:'排队'})
  expect(await f.poll()).toBeNull()
  await f.post('capacity',{revision:1,max:null})
  expect((await f.poll()).started).toBe(false)
})

async function autonomous(f,count=1) {
  const members=[]
  for (let i=0;i<count;i++) {
    const bot=await f.post('bots',{name:'编辑'+i,instructions:'核对',deviceId:f.deviceId})
    members.push({botId:bot.id,botRevision:bot.revision,role:'校对'+i})
  }
  const squad=await f.post('collaboration/squads',{name:'编审小队',leader:f.ref,members})
  const parent=await f.post('tickets',{title:'发布前准备',description:'检查材料',acceptance:'提供报告'})
  const assign={ticketId:parent.id,version:parent.version,squadId:squad.id,squadRevision:squad.revision,
    confirm:true,autonomous:true,operationId:'authorize-squad'}
  const leader=await f.send('collaboration/assign',assign)
  expect(await f.send('collaboration/assign',assign)).toEqual(leader)
  expect((await f.client('poll',{})).job).toBeNull()
  const first=await f.poll()
  expect(first.prompt).toContain(members[0].botId)
  const turn=await f.start(first,'leader-session')
  const tasks=members.map(({botId},i)=>({botId,title:'核对'+i,description:'检查',acceptance:'给出结论'}))
  const plan=JSON.stringify({tasks})
  const ticket=async (id=parent.id)=>(await f.board()).tickets.find(t=>t.id===id)
  const current=async (id=parent.id)=>{
    const b=await f.board()
    return b.assignments.find(a=>a.id===b.tickets.find(t=>t.id===id).assignmentId)
  }
  const review=async (t,decision='accept',status)=>f.post('tickets/'+t.id+'/review',{
    assignmentId:t.assignmentId,version:t.version,decision,note:'已核实',operationId:'review-'+t.assignmentId+'-'+decision},status)
  return {squad,parent,leader,members,turn,tasks,plan,ticket,current,review}
}

test('autonomous squad dispatches once, waits across restarts and resumes the original leader for a human verdict',async()=>{
  await using f=await setup()
  const s=await autonomous(f,2)
  await s.turn.complete(s.plan)
  await s.turn.complete(s.plan)
  const a=await s.current()
  expect(a).toMatchObject({status:'waiting',autonomy:{phase:'waiting'}})
  expect(a.canContinue).toBeUndefined()
  const [left,right]=a.autonomy.childIds
  expect((await f.board()).tickets).toHaveLength(3)
  expect((await s.ticket(left)).parentId).toBe(s.parent.id)
  expect((await s.current(right)).botId).toBe(s.members[1].botId)
  await s.review(await s.ticket(),'accept',409)
  await f.send('tickets/'+s.parent.id+'/continue',{assignmentId:s.leader.id,version:(await s.ticket()).version,instruction:'跳过'},409)
  await f.restart()
  for (const [i,id] of [left,right].entries()) {
    const job=await f.poll()
    expect(job.thread.ticketId).toBe(id)
    expect(job.thread.previousId).toBeNull()
    await (await f.start(job)).complete('交付证据'+i)
  }
  await s.review(await s.ticket(right))
  expect(await f.poll()).toBeNull()
  await f.restart()
  const final=await s.ticket(left)
  await s.review(final)
  await s.review(final)
  await s.turn.complete(s.plan)
  await f.restart()
  const resume=await f.poll()
  expect(resume.thread.previousId).toBe(s.leader.id)
  expect(resume.prompt).toContain('交付证据0')
  expect(resume.prompt).toContain('交付证据1')
  expect(resume.prompt).not.toContain('检查材料')
  expect((await s.current()).autonomy.phase).toBe('summarizing')
  const end=await f.start(resume,'leader-session')
  await end.complete('最终报告')
  await end.complete('最终报告')
  expect((await s.current()).autonomy.phase).toBe('review')
  expect((await s.ticket()).status).toBe('review')
  expect((await f.board()).assignments).toHaveLength(4)
  await s.review(await s.ticket())
  expect((await s.ticket()).status).toBe('accepted')
  expect(await f.poll()).toBeNull()
})

test('a bad plan never spawns a partial batch, cannot be accepted or continued, and can be sent back',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  const text=JSON.stringify({tasks:[s.tasks[0],{...s.tasks[0],botId:s.squad.leader.botId}]})
  await s.turn.complete(text)
  await s.turn.complete(text)
  const parent=await s.ticket()
  expect((await s.current()).autonomy.phase).toBe('blocked')
  expect((await f.board()).tickets).toHaveLength(1)
  expect(await f.poll()).toBeNull()
  await s.review(parent,'accept',409)
  await s.review(parent,'rework')
  expect((await s.ticket()).status).toBe('backlog')
  expect((await s.current()).canContinue).toBeUndefined()
})

test('brief grant withdrawal prevents an old plan from resuming through an owner review',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  await s.turn.complete(s.plan)
  const job=await f.poll()
  await (await f.start(job)).complete('子单交付')
  await f.grant('viewer')
  await f.grant('dispatcher')
  await f.restart()
  await s.review(await s.ticket(job.thread.ticketId))
  expect((await s.current()).autonomy.phase).toBe('blocked')
  expect(await f.poll()).toBeNull()
})

test('manual stop during the barrier prevents queued members from running',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  await s.turn.complete(s.plan)
  const t=await s.ticket()
  const job=await f.poll()
  await f.send('tickets/'+t.id+'/stop',{version:t.version,assignmentId:t.assignmentId})
  expect(await f.poll()).toBeNull()
  expect((await s.ticket(job.thread.ticketId)).status).toBe('backlog')
  expect((await s.current()).autonomy.phase).toBe('blocked')
})

test('editing a squad during the first native turn invalidates its pending delegation',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  await f.post('collaboration/squads',{id:s.squad.id,revision:1,archived:true})
  await s.turn.complete(s.plan)
  expect((await s.current()).autonomy.phase).toBe('blocked')
  expect(await f.poll()).toBeNull()
  expect((await f.board()).tickets).toHaveLength(1)
})

test('a dispatcher cannot turn the leader into a proxy for a private squad member',async()=>{
  await using f=await setup()
  const member=await f.post('bots',{name:'受限',instructions:'核对',deviceId:f.deviceId,access:{mode:'private'}})
  const squad=await f.post('collaboration/squads',{name:'编辑组',leader:f.ref,
    members:[{botId:member.id,botRevision:member.revision,role:'核对'}]})
  const t=await f.post('tickets',{title:'总稿',acceptance:'完整'})
  const input={ticketId:t.id,version:t.version,squadId:squad.id,squadRevision:squad.revision,confirm:true}
  await f.send('collaboration/assign',{...input,autonomous:true},403)
  expect(await f.poll()).toBeNull()
  await f.send('collaboration/assign',input)
  expect((await f.poll()).prompt).toContain('不会自动调用成员')
})

test('removing a returned child from its parent stops an otherwise unreachable barrier',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  await s.turn.complete(s.plan)
  const job=await f.poll()
  await (await f.start(job)).complete('待修')
  const child=await s.review(await s.ticket(job.thread.ticketId),'rework')
  await f.post('tickets/'+child.id+'/edit',{version:child.version,parentId:null})
  expect((await s.current()).autonomy.phase).toBe('blocked')
  expect(await f.poll()).toBeNull()
})

test('oversize handoff cannot roll back the last child acceptance or silently truncate evidence',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  await s.turn.complete(s.plan)
  const job=await f.poll()
  await (await f.start(job)).complete('证据'.repeat(24000))
  const child=await s.review(await s.ticket(job.thread.ticketId))
  expect(child.status).toBe('accepted')
  expect((await s.current()).autonomy.notice).toContain('128 KB')
  expect(await f.poll()).toBeNull()
})

test('a leader cannot add a workflow to a roster-only authorization',async()=>{
  await using f=await setup()
  const s=await autonomous(f)
  await s.turn.complete(JSON.stringify({tasks:[s.tasks[0],{workflowId:crypto.randomUUID(),title:'代码',acceptance:'测试'}]}))
  expect((await s.current()).autonomy.phase).toBe('blocked')
  expect((await f.board()).tickets).toHaveLength(1)
  expect(await f.poll()).toBeNull()
})
