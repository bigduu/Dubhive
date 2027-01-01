import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const ticket = { title: '核对发布', acceptance: '提交记录' }
const ref = bot => ({ botId: bot.id, botRevision: bot.revision })
const privateAccess = { mode: 'private', memberIds: [] }

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-permission-'))
  const app = createServer({ home, port: 0 })
  const admin = connection(app)
  const owner = await admin.request('setup', { name:'项目负责人', password:crypto.randomUUID() })
  const project = await admin.request('projects', { name: '分工' })
  const postAs = user => (path, data, status) =>
    user.project(project, path, { operationId: crypto.randomUUID(), ...data }, status)
  const post = postAs(admin)
  const account = { name:'项目成员', password:crypto.randomUUID() }
  const member = await admin.request('users', account)
  const other = connection(app)
  await other.request('login', account)
  const grant = role => post('grants', { subjectType:'user', subjectId:member.id, role })
  await grant('dispatcher')
  const { code } = await post('pair', {})
  const { token, deviceId } = await connection(app).client('register', {
    code, name:'电脑', workspace:'项目目录', harness:'ACP',
  })
  const bot = (name, access) => post('bots', { name, deviceId, instructions:'核对', access })
  const { client } = connection(app, token)
  const poll = async () => (await client('poll', { sessions:true, nativeSessions:true })).job
  async function start(job) {
    const claim = { id:job.id, generation:job.generation, claimId:crypto.randomUUID() }
    await client('start', { ...claim, sessions:true, nativeSessions:true })
    const session = { ...claim, sessionId:crypto.randomUUID() }
    await client('report', { ...session, status:'running', sessionMode:'new', ...(job.nativeSessions && { resumable:true }) })
    return summary => client('report', { ...session, status:'completed', summary })
  }
  return { owner, member, post, send:postAs(other), board:()=>admin.board(project), shared:()=>other.board(project),
    poll, start, bot, grant, async [Symbol.asyncDispose]() {
      await app.stop()
      rmSync(home,{ recursive:true, force:true })
    } }
}

test('creator, project access, member validation and grant revocation are independent', async () => {
  await using f = await fixture()
  const bot = await f.bot('校对')
  expect(bot).toMatchObject({ ownerId:f.owner.id, access:{mode:'project',memberIds:[]} })
  expect((await f.shared()).bots[0].canInvoke).toBe(true)
  const restricted = { mode:'members', memberIds:[f.member.id] }
  await f.send('bots', { ...bot, access:privateAccess }, 403)
  await f.post('bots', { ...bot, access:{ mode:'members', memberIds:[crypto.randomUUID()] } }, 409)
  await f.post('bots', { ...bot, access:{ mode:'members', memberIds:[f.owner.id] } }, 400)
  await f.post('bots', { ...bot, access:null }, 400)
  const saved = await f.post('bots', { ...bot, ownerId:f.member.id, access:restricted })
  expect(saved.ownerId).toBe(f.owner.id)
  expect((await f.board()).bots[0].access).toEqual(restricted)
  expect((await f.shared()).bots[0].access).toEqual({ mode:'members' })
  const item = await f.send('tickets', { ...ticket, dispatch:ref(saved) })
  await f.grant('viewer')
  expect((await f.shared()).bots[0].canInvoke).toBe(false)
  await f.grant('dispatcher')
  expect((await f.shared()).tickets.find(t => t.id === item.id).status).toBe('backlog')
  expect(await f.poll()).toBeNull()
  const { access, ...edit } = saved
  expect((await f.post('bots', edit)).access).toEqual(restricted)
})

test('private downstream steps prevent direct, create-time and column dispatch without partial writes', async () => {
  await using f = await fixture()
  const first = await f.bot('开放')
  const last = await f.bot('受限', privateAccess)
  const flow = await f.post('workflows', { name:'交接', steps:[first,last].map(b=>({name:b.name,...ref(b)})) })
  const dispatch = { workflowId:flow.id, workflowRevision:flow.revision }
  expect((await f.shared()).bots.map(b=>b.canInvoke)).toEqual([true,false])
  expect((await f.board()).bots[1].canInvoke).toBe(true)
  await f.send('tickets', { ...ticket, dispatch:ref(last) }, 403)
  await f.send('tickets', { ...ticket, dispatch }, 403)
  const t = await f.send('tickets', ticket)
  const path = 'tickets/' + t.id + '/'
  await f.send(path+'dispatch', { ...ref(last), version:t.version }, 403)
  await f.send(path+'dispatch', { ...dispatch, version:t.version }, 403)
  const lane = { id:'custom-'+crypto.randomUUID(),name:'交接',stage:'backlog',hidden:false,builtin:false,
    handoff:{kind:'workflow',id:flow.id,revision:flow.revision} }
  await f.post('columns', { revision:0, columns:[...(await f.board()).boardColumns,lane] })
  const { ticketOrder } = await f.shared()
  await f.send(path+'order', { version:t.version,side:'after',anchorId:null,columnId:lane.id,handoff:lane.handoff,
    sourceRevision:ticketOrder[t.columnId].revision,revision:ticketOrder[lane.id].revision },403)
  const state = await f.board()
  expect(state.tickets).toHaveLength(1)
  expect(state.tickets[0]).toMatchObject({ columnId:t.columnId,version:t.version,status:'backlog' })
  expect(state.assignments).toHaveLength(0)
  await f.post(path+'dispatch', { ...dispatch, version:t.version })
  expect(await f.poll()).toBeTruthy()
})

test('native continuation requires the new caller to have bot access', async () => {
  await using f = await fixture()
  const bot = await f.bot('专用', privateAccess)
  const t = await f.post('tickets', { ...ticket, dispatch:ref(bot) })
  const job = await f.poll()
  const deliver = await f.start(job)
  await deliver('完成')
  expect((await f.board()).assignments[0].canContinue).toBe(true)
  const state = await f.shared()
  expect(state.assignments[0].canContinue).toBeUndefined()
  const command = { assignmentId:job.id,instruction:'补充依据',version:state.tickets[0].version }
  await f.send('tickets/'+t.id+'/continue',command,403)
  await f.post('tickets/'+t.id+'/continue',command)
  expect((await f.poll()).thread.previousId).toBe(job.id)
})

test('restricting an agent invalidates reservations and stops pending workflow approvals', async () => {
  await using f = await fixture()
  const writer = await f.bot('开发')
  const qa = await f.bot('验收')
  const flow = await f.post('workflows', { name:'审批', steps:[
    { ...ref(writer),name:'实现',reviewRequired:true },{ ...ref(qa),name:'复测' },
  ] })
  const t = await f.send('tickets', { ...ticket, dispatch:{workflowId:flow.id,workflowRevision:1} })
  const job = await f.poll()
  const deliver = await f.start(job)
  await deliver('第一次交付')
  const reserved = await f.send('tickets',ticket)
  await f.send('tickets/'+reserved.id+'/dispatch',{ ...ref(qa),version:reserved.version,
    runAt:new Date(Date.now()+60000).toISOString() })
  const changed = await f.post('bots', { ...qa, access:privateAccess })
  await f.post('bots', { ...changed, access:qa.access })
  const state = await f.board()
  expect(state.assignments[0].handoffStopped).toBe(true)
  expect(state.tickets[1].status).toBe('backlog')
  await f.post('tickets/'+t.id+'/review', { version:state.tickets[0].version,assignmentId:job.id,decision:'approve' },409)
  expect(await f.poll()).toBeNull()
})

test('Triage cannot run a restricted classifier for another dispatcher or spend its own grants on a target', async () => {
  await using f = await fixture()
  const classifier = await f.bot('专用分配员', privateAccess)
  const qa = await f.bot('复核', privateAccess)
  const cfg = { revision:0,mode:'auto',...ref(classifier),targets:[{kind:'bot',id:qa.id,revision:qa.revision}] }
  await f.post('tickets/triage-settings',cfg)
  const t = await f.send('tickets',ticket)
  const run = (await f.shared()).routing[t.id]
  expect(run.status).toBe('failed')
  await f.send('tickets/'+t.id+'/routing', { version:t.version,runId:run.id,runStatus:run.status,
    settingsRevision:1,decision:'retry' },403)
  expect(await f.poll()).toBeNull()
  const open = await f.bot('开放分配员')
  await f.post('tickets/triage-settings',{ ...cfg,revision:1,...ref(open) })
  const next = await f.send('tickets',ticket)
  const deliver = await f.start(await f.poll())
  await deliver(JSON.stringify({choice:'T1',reason:'需要复核'}))
  expect(await f.poll()).toBeNull()
  const advice = (await f.shared()).routing[next.id]
  expect(advice).toMatchObject({status:'suggested',canApply:false})
  const input = { version:next.version, runId:advice.id, decision:'apply' }
  await f.send('tickets/'+next.id+'/routing',input,403)
  expect((await f.board()).routing[next.id].canApply).toBe(true)
  await f.post('tickets/'+next.id+'/routing',input)
  expect(await f.poll()).toBeTruthy()
})
