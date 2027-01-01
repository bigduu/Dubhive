import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function fixture(git = true, named = false, start = true) {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-review-'))
  let app = createServer({ home, port: 0 })
  const server = { get url() { return app.url } }
  const owner = connection(server)
  await owner.request('setup', { name: '项目负责人', password: crypto.randomUUID() })
  const project = await owner.request('projects', { name: '审核' })
  const post = (path, data, status) => owner.project(project, path, { operationId: crypto.randomUUID(), ...data }, status)
  const { code } = await post('pair')
  const { token, deviceId } = await connection(server).client('register', {
    code, name: '本机', workspace: '工作区', harness: 'ACP',
    ...(git && { git: { repository: 'source', base: 'a'.repeat(40), check: 'bun test' } }),
  })
  const bot = await post('bots', { name: '执行端', instructions: '按验收标准交付', deviceId })
  const ref = { botId: bot.id, botRevision: bot.revision }
  const flow = await post('workflows', { name: '人审流程', steps: [
    { ...ref, name: '开发', reviewRequired: true, mode: git ? 'write' : 'text' },
    { ...ref, name: 'QA', onFailure: 0, mode: git ? 'test' : 'text' },
  ] })
  const ticket = await post('tickets', { title: '导出', acceptance: '保留标题' })
  const route = 'tickets/' + ticket.id + '/'
  const board = () => owner.board(project)
  async function grant(role) {
    const credentials = { name: role, password: crypto.randomUUID() }
    const { id } = await owner.request('users', credentials)
    const actor = connection(server)
    await actor.request('login', credentials)
    await post('grants', { subjectType: 'user', subjectId: id, role })
    return { id, send: (name, data, status) => actor.project(project, route + name, data, status) }
  }
  const reviewer = await grant('reviewer')
  const dispatcher = await grant('dispatcher')
  if (named) {
    const extra = { boardStage:'实现', humanStep:{ name:'发布清单', instructions:'提供版本号', memberId:reviewer.id } }
    const updated = await post('workflows',{ id:flow.id,revision:flow.revision,name:flow.name,
      steps:[{ ...flow.steps[0],...extra },flow.steps[1]] })
    Object.assign(flow,updated)
  }
  const plan = { workflowId: flow.id, workflowRevision: flow.revision, version: 1, operationId: 'dispatch' }
  if (start) await dispatcher.send('dispatch', plan)
  const { client } = connection(server, token)
  const native = { sessions: true, nativeSessions: true }
  const poll = async () => (await client('poll', native)).job
  async function complete(job, letter, exitCode = 0) {
    const key = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await client('start', { ...key, ...native })
    const writing = !git || job.git.mode === 'write'
    const sessionId = writing ? '原开发会话' : job.id
    await client('report', { ...key, sessionId, status: 'running', sessionMode: job.thread.previousId ? 'loaded' : 'new', resumable: true })
    const head = letter.repeat(40)
    const receipt = { ...key, sessionId, status: 'completed', summary: '交付完成', ...(git && {
      git: writing ? { head, ref: 'refs/heads/dubhive/' + job.git.runId + '/' + job.id } :
        { head, ref: null, check: { name: 'bun test', exitCode, durationMs: 245, output: '验收测试' } },
    }) }
    await client('report', receipt)
    await client('report', receipt)
  }
  async function vote(decision, note) {
    const [row] = (await board()).tickets
    return { assignmentId: row.assignmentId, version: row.version, operationId: crypto.randomUUID(), decision, note }
  }
  return { post, poll, board, complete, vote, reviewer, dispatcher, bot, flow, route,
    async restart() { await app.stop(); app = createServer({ home, port: 0 }) },
    async [Symbol.asyncDispose]() { await app.stop(); rmSync(home, { recursive: true, force: true }) } }
}

test('each commit requires a new human review before QA, including native-session repairs', async () => {
  await using f = await fixture()
  const { board, poll, complete, vote, reviewer, dispatcher } = f
  const first = await poll()
  await complete(first, 'b')
  await f.restart()
  expect(await poll()).toBeNull()
  const pending = await board()
  expect(pending.reviews[0].pendingReview).toBe(true)
  expect(pending.workIndex[0].pendingReview).toBe(true)
  expect(pending.assignments[0]).toMatchObject({ pendingReview: true, status: 'review', outcome: 'pass' })
  expect(pending.assignments[0].canContinue).toBeUndefined()
  const approve = await vote('approve', '检查边界')
  await dispatcher.send('review', approve, 403)
  await dispatcher.send('continue', { ...approve, decision: undefined, note: undefined, instruction: '直接继续' }, 409)
  await reviewer.send('review', { ...approve, decision: 'accept' }, 409)
  await reviewer.send('review', { ...approve, assignmentId: 'wrong' }, 409)
  await reviewer.send('review', approve)
  await reviewer.send('review', approve)
  const qa = await poll()
  expect(qa.git).toMatchObject({ mode: 'test', input: 'b'.repeat(40), sourceId: first.id })
  expect(qa.prompt).toContain('检查边界')
  await complete(qa, 'b', 1)
  const fix = await poll()
  expect(fix.thread.previousId).toBe(first.id)
  expect(fix.prompt).toContain('验收测试')
  await complete(fix, 'c')
  expect(await poll()).toBeNull()
  await reviewer.send('review', { ...approve, operationId: 'stale' }, 409)
  await reviewer.send('review', await vote('approve'))
  const secondQA = await poll()
  expect(secondQA.git).toMatchObject({ input: 'c'.repeat(40), sourceId: fix.id })
  await complete(secondQA, 'c')
  const ready = await board()
  expect(ready.reviews[0].pendingReview).toBeUndefined()
  expect(ready.assignments.map(a => a.status)).toEqual(['handed_off', 'returned', 'handed_off', 'review'])
  await reviewer.send('review', await vote('accept'))
  expect((await board()).tickets[0].status).toBe('accepted')
})

test('reviewers can request a correction only in the approved, pinned workflow', async () => {
  await using f = await fixture(false)
  const { complete, vote, poll, reviewer, board, post, dispatcher } = f
  const job = await poll()
  await complete(job, 'b')
  await reviewer.send('review', await vote('return', ''), 400)
  await reviewer.send('review', await vote('return', '请补一行说明'))
  const fix = await poll()
  expect(fix.thread.previousId).toBe(job.id)
  expect(fix.prompt).toContain('请补一行说明')
  expect(fix.prompt).not.toContain('交付完成')
  expect(fix.instruction).toBeUndefined()
  await complete(fix, 'c')
  expect((await board()).assignments[1].workflow.reworks).toBe(0)
  const grant = { subjectType: 'user', subjectId: dispatcher.id }
  await post('grants', { ...grant, role: 'viewer' })
  await post('grants', { ...grant, role: 'dispatcher' })
  await reviewer.send('review', await vote('approve'), 409)
  expect(await poll()).toBeNull()
  await reviewer.send('review', await vote('rework', '重新安排'))
  expect((await board()).tickets[0].status).toBe('backlog')
})

test('changed bindings do not release pending handoffs and invalid checkpoints cannot be saved', async () => {
  await using f = await fixture()
  const { post, flow, bot, vote, complete, poll, board, reviewer } = f
  const [dev, qa] = flow.steps
  await post('workflows', { name: '错放', steps: [dev] }, 400)
  await post('workflows', { name: '类型', steps: [{ ...dev, reviewRequired: 'true' }, qa] }, 400)
  await complete(await poll(), 'b')
  await post('bots', { ...bot, instructions: '修订工作指令' })
  await reviewer.send('review', await vote('approve'), 409)
  expect((await board()).assignments[0].pendingReview).toBe(true)
  expect(await poll()).toBeNull()
})

test('re-enabling a workflow does not grant a suspended review permission to launch QA', async () => {
  await using f = await fixture()
  const { post, flow, vote, complete, poll, board, reviewer } = f
  await complete(await poll(), 'b')
  const disabled = await post('workflows', { id: flow.id, revision: flow.revision, disabled: true })
  await post('workflows', { ...flow, revision: disabled.revision })
  await reviewer.send('review', await vote('approve'), 409)
  expect((await board()).assignments[0]).toMatchObject({ pendingReview: true, handoffStopped: true })
  expect(await poll()).toBeNull()
})

test('business stages follow the pinned execution, a named handoff carries a mandatory work product into QA',async()=>{
  await using f = await fixture(true,true)
  const { board, poll, complete, post, reviewer, vote, route } = f
  expect((await board()).workIndex[0]).toMatchObject({ workflowStage:'实现',stepNumber:0 })
  const job = await poll()
  await complete(job,'b')
  await f.restart()
  const state = await board()
  expect(state.workIndex[0]).toMatchObject({ humanStage:'发布清单', handlerId:reviewer.id, pendingReview:true })
  expect(state.reviews).toHaveLength(0)
  expect(await poll()).toBeNull()
  await post(route+'review',await vote('approve','代交'),403)
  await reviewer.send('review',await vote('approve',' '),400)
  await reviewer.send('review',await vote('accept'),409)
  await post(route+'order',{version:state.tickets[0].version,columnId:'accepted'},409)
  expect(await poll()).toBeNull()
  const decision = await vote('approve','版本 2.4')
  await reviewer.send('review',decision)
  await reviewer.send('review',decision)
  const check = await poll()
  expect(check.prompt).toContain('版本 2.4')
  expect(check.prompt).toContain('发布清单')
  expect((await board()).workIndex[0]).toMatchObject({workflowStage:'QA',stepNumber:1})
  await complete(check,'b')
  expect((await board()).reviews).toHaveLength(1)
  await reviewer.send('review',await vote('accept'))
  expect((await board()).tickets[0].status).toBe('accepted')
})

test('step validation, frozen labels and a revoked human handler never silently dispatch the next agent',async()=>{
  await using f = await fixture(false,true)
  const { board, poll, complete, post, reviewer, dispatcher, vote, flow, route } = f
  const [first,last] = flow.steps
  const {memberName, ...humanStep} = first.humanStep
  const save = (extra,status) => post('workflows',{id:flow.id,name:flow.name,revision:flow.revision,
    steps:[{...first,humanStep,boardStage:'新的阶段',...extra},last]},status)
  await save({boardStage:' '},400)
  await save({humanStep:{...humanStep,memberId:dispatcher.id}},409)
  await save({reviewRequired:false},400)
  await save({humanStep:{...humanStep,memberName:'伪造'}},400)
  const job = await poll()
  await save({})
  expect((await board()).workIndex[0].workflowStage).toBe('实现')
  await complete(job,'b')
  const grant = { subjectType:'user',subjectId:reviewer.id }
  await post('grants',{...grant,role:'viewer'})
  await post('grants',{...grant,role:'reviewer'})
  await reviewer.send('review',await vote('approve','重新授权后代交'),409)
  expect(await poll()).toBeNull()
  await post(route+'review',await vote('rework','重新分配'))
  expect((await board()).tickets[0].status).toBe('backlog')
})

test('stage drops lock default, entry and frozen handoffs, including returns and retries after restart',async()=>{
  await using f = await fixture(true,false,false)
  const {board,poll,complete,reviewer,dispatcher,post,vote,flow} = f
  await post('workflows/default',{revision:0,defaultId:flow.id})
  const entry = {lane:'step:开发',settingsRevision:1,intakeRevision:0}
  const request = {workflowId:flow.id, workflowRevision:1, version:1, operationId:'launch',stageTarget:entry}
  const invalid = patch => dispatcher.send('dispatch',{...request, stageTarget:{...entry,...patch}},409)
  await invalid({lane:'step:QA'})
  await invalid({lane:'accepted'})
  await invalid({intakeRevision:1})
  await invalid({settingsRevision:0})
  await reviewer.send('dispatch',request,403)
  await post('workflows/default',{revision:1,defaultId:null})
  await invalid({})
  await post('workflows/default',{revision:2,defaultId:flow.id})
  entry.settingsRevision=3
  const initial = await dispatcher.send('dispatch',request)
  await f.restart()
  expect((await dispatcher.send('dispatch',request)).id).toBe(initial.id)
  await dispatcher.send('dispatch',{...request,operationId:'double'},409)
  expect((await board()).assignments).toHaveLength(1)
  const first = await poll()
  await complete(first,'b')
  const premature = {...await vote('accept'),stageTarget:{lane:'accepted'}}
  await reviewer.send('review',premature,409)
  const back = {...await vote('return','修复'),stageTarget:{lane:'step:开发',index:0}}
  await reviewer.send('review',{...back,stageTarget:{lane:'step:QA',index:1}},409)
  await reviewer.send('review',back)
  const fix = await poll()
  expect(fix.thread.previousId).toBe(first.id)
  await complete(fix,'c')
  await post('workflows',{...flow,steps:[flow.steps[0],{...flow.steps[1],boardStage:'新版 QA'}]})
  const approve = {...await vote('approve'),stageTarget:{lane:'step:QA',index:1}}
  await reviewer.send('review',{...approve,stageTarget:{lane:'step:新版 QA',index:1}},409)
  await reviewer.send('review',{...approve,stageTarget:{lane:'step:QA',index:0}},409)
  await dispatcher.send('review',approve,403)
  await reviewer.send('review',approve)
  await reviewer.send('review',approve)
  const review = await board()
  expect(review.assignments).toHaveLength(3)
  expect(review.assignments.at(-1).workflow.revision).toBe(1)
  const [reserved] = review.tickets
  await dispatcher.send('cancel',{version:reserved.version,assignmentId:reserved.assignmentId,operationId:'skip-qa',
    columnId:'backlog',stageTarget:{lane:'column:backlog',columnRevision:0}},409)
  const qa = await poll()
  expect(qa.git.mode).toBe('test')
  await complete(qa,'c')
  const accept = {...await vote('accept'),stageTarget:{lane:'accepted'}}
  await reviewer.send('review',{...accept,stageTarget:{lane:'step:开发'}},409)
  await reviewer.send('review',accept)
  await reviewer.send('review',accept)
  expect((await board()).tickets[0].status).toBe('accepted')
})

test('only an initial reservation may be pulled back to the exact manual lane',async()=>{
  await using f = await fixture(false)
  const {board,dispatcher} = f
  const [t] = (await board()).tickets
  const body = {operationId:'cancel-stage',version:t.version,assignmentId:t.assignmentId,columnId:'backlog'}
  const stageTarget = {lane:'column:backlog',columnRevision:0}
  await dispatcher.send('cancel',{...body,stageTarget:{...stageTarget,columnRevision:2}},409)
  await dispatcher.send('cancel',{...body,stageTarget:{...stageTarget,lane:'accepted'}},409)
  await dispatcher.send('cancel',{...body,stageTarget})
  expect((await board()).tickets[0].status).toBe('backlog')
})
