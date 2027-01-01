import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-notices-'))
  const start = () => createServer({ home, port: 0 })
  let server = start()
  const space = {
    get url() { return server.url },
    async restart() { await server.stop(); server = start() },
    async [Symbol.asyncDispose]() {
      await server.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
  try {
    const owner = connection(space)
    const account = name => ({ name, password: crypto.randomUUID() })
    const admin = await owner.request('setup', account('产品'))
    const project = await owner.request('projects',{ name:'项目 A' })
    const other = await owner.request('projects',{ name:'项目 B' })
    const grant = (id,role) => owner.project(project,'grants',{ subjectType:'user', subjectId:id, role })
    async function person(name,role) {
      const actor = connection(space)
      const credentials = account(name)
      const { id } = await owner.request('users', credentials)
      await actor.request('login',credentials)
      if(role) await grant(id,role)
      return { ...actor, id }
    }
    const member = await person('测试甲','dispatcher')
    const reviewer = await person('审查者','reviewer')
    const post = (actor,path,data,status) => actor.project(project,path,{operationId:crypto.randomUUID(),...data},status)
    const ticket = await post(owner,'tickets',{ title:'复核交付版本',acceptance:'附证据' })
    const call = (actor,action,data,status) => post(actor,'tickets/'+ticket.id+'/'+action,data,status)
    const list = async (actor,data) => (await actor.request('notifications',{action:'list',...data})).rows
    return Object.assign(space,{owner,admin,member,reviewer,project,other,grant,person,post,ticket,call,list})
  } catch(error) {
    await space[Symbol.asyncDispose]()
    throw error
  }
}

test('followed comments, mentions and replies deduplicate per recipient and never advance the ticket version',async()=>{
  await using s=await fixture()
  const { owner,member,reviewer,project,ticket,call,list }=s
  await call(member,'follow',{subscribed:true})
  await call(member,'read',{version:1})
  const comment={ version:1, operationId:'initial', body:'@测试甲 请核对', mentions:[member.id] }
  const first=await call(reviewer,'comment',comment)
  await call(reviewer,'comment',comment)
  const b=await member.board(project)
  expect(b.workIndex[0]).toMatchObject({version:1,unread:true,subscribed:true})
  expect(b.notifications.unread).toBe(1)
  const old=b.noticeCursors[ticket.id]
  expect(await list(member)).toMatchObject([{id:old,kind:'mention',target:'activity',targetId:first.id}])
  await call(owner,'comment',{version:1,body:'补充'})
  await call(member,'read',{version:1,noticeCursor:old})
  const later=await member.board(project)
  expect(later.ticketActions[ticket.id].unread).toBe(true)
  expect(later.notifications.unread).toBe(1)
  await call(member,'read',{version:1,noticeCursor:later.noticeCursors[ticket.id]})
  await call(member,'comment',{version:1,body:'复核通过',replyTo:first.id})
  expect((await list(reviewer)).map(r=>r.kind)).toEqual(['reply'])
  await s.restart()
  expect((await member.board(project)).ticketActions[ticket.id].unread).toBe(false)
  expect((await list(member)).map(r=>r.unread)).toEqual([0,0])
  const detached=await s.post(owner,'tickets',{title:'另一工单'})
  await s.post(owner,'tickets/'+detached.id+'/comment',{version:1,body:'跨工单',replyTo:first.id},409)
  const outsider=await s.person('外部')
  await call(owner,'comment',{version:1,body:'@外部',mentions:[outsider.id]},409)
  await call(owner,'comment',{version:1,body:'缺少目标',mentions:[member.id]},409)
  expect(await list(outsider)).toEqual([])
})

test('assignment, attachment and review notices respect scope, state, snooze expiry and stale read-all',async()=>{
  await using s=await fixture()
  const {owner,member,reviewer,ticket,call,list,grant}=s
  await call(owner,'edit',{version:1,assigneeId:member.id})
  const [item]=await list(member)
  expect(item.kind).toBe('assigned')
  const edit=(actor,action,extra={},status)=>actor.request('notifications',{id:item.id,action,...extra},status)
  await edit(owner,'archive',{},404)
  await edit(member,'archive')
  expect(await list(member)).toEqual([])
  expect((await list(member,{tab:'archived'}))[0].unread).toBe(1)
  await edit(member,'restore')
  await edit(member,'snooze',{ until:new Date(Date.now()+3600000).toISOString() })
  expect((await list(member,{tab:'snoozed'}))[0].kind).toBe('assigned')
  expect((await member.board()).notifications.unread).toBe(0)
  await edit(member,'wake')
  await edit(member,'read')
  expect(await list(member,{unread:true})).toEqual([])
  await edit(member,'unread')
  const upload={ operationId:'proof', name:'QA.md',base64:Buffer.from('报告').toString('base64') }
  const artifact=await call(reviewer,'artifacts',upload)
  await call(reviewer,'artifacts',upload)
  await edit(member,'read-all')
  expect(await list(member,{unread:true})).toMatchObject([{kind:'attachment',targetId:artifact.id}])
  await call(member,'submit',{version:2,summary:'实测'})
  expect((await list(reviewer))[0].kind).toBe('review')
  await call(reviewer,'review',{version:3,decision:'accept',note:'已核对'})
  expect((await list(member))[0].kind).toBe('accepted')
  await grant(member.id,null)
  expect(await list(member)).toEqual([])
  expect((await member.board()).notifications.unread).toBe(0)
  await edit(member,'archive',{},404)
  await connection(s).request('notifications',{action:'list'},401)
})

test('handoff distinguishes human review, failed QA, fresh approvals and final acceptance',async()=>{
  await using s=await fixture()
  const { owner,member,reviewer,project,post,call,list }=s
  const {code}=await post(owner,'pair',{})
  const {token,deviceId}=await connection(s).client('register',{
    code,name:'本机',workspace:'workspace',harness:'ACP',
    git:{ repository:'source', base:'a'.repeat(40), check:'bun test' },
  })
  const bot=await post(owner,'bots',{name:'执行',instructions:'核对',deviceId})
  const binding={botId:bot.id,botRevision:bot.revision}
  const flow=await post(owner,'workflows',{ name:'开发 → 人审 → QA',steps:[
    { ...binding,name:'开发',mode:'write',reviewRequired:true },
    { ...binding,name:'QA',mode:'test',onFailure:0 },
  ]})
  await call(member,'dispatch',{version:1,workflowId:flow.id,workflowRevision:flow.revision})
  const {client}=connection(s,token)
  const native={sessions:true,nativeSessions:true}
  async function settle(letter,exitCode) {
    const {job}=await client('poll',native)
    const key={ id:job.id, generation:job.generation, claimId:crypto.randomUUID() }
    await client('start',{...key,...native})
    const writing=job.git.mode==='write'
    const sessionId=writing?'dev':job.id
    await client('report',{...key,status:'running',sessionId,
      sessionMode:job.thread.previousId?'loaded':'new',resumable:true})
    const head=letter.repeat(40)
    const report={ ...key,status:'completed',sessionId,summary:'交付',
      git:writing?{head,ref:'refs/heads/dubhive/'+job.git.runId+'/'+job.id}:
        {head,ref:null,check:{name:'bun test',durationMs:1,exitCode,output:'测试日志'}} }
    await client('report',report)
    await client('report',report)
    return job.id
  }
  async function vote(decision){
    const { assignmentId,version }=(await reviewer.board(project)).tickets[0]
    await call(reviewer,'review',{decision,assignmentId,version,note:'核对通过'})
  }
  const first=await settle('b')
  expect((await list(reviewer))[0]).toMatchObject({kind:'gate',target:'assignment',targetId:first})
  await vote('approve')
  const failed=await settle('b',1)
  await s.restart()
  expect((await list(member))[0]).toMatchObject({kind:'returned',target:'artifact',targetId:'check-'+failed})
  await settle('c')
  await vote('approve')
  await settle('c',0)
  await vote('accept')
  expect((await list(member)).map(n=>n.kind)).toEqual(['accepted','review','approved','gate','returned','approved','gate'])
  expect((await list(reviewer)).map(n=>n.kind)).toEqual(['review','gate','returned','gate'])
})
