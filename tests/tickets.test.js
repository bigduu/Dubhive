import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function space() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-tickets-'))
  let app = createServer({ home, port: 0 })
  return {
    get url() { return app.url },
    async restart(seed) {
      await app.stop()
      if (seed) {
        const db = new Database(join(home, 'space.sqlite'))
        try { seed(db) } finally { db.close() }
      }
      app = createServer({ home, port: 0 })
    },
    async [Symbol.asyncDispose]() {
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

const credentials = name => ({ name, password: 'p0-ticket-fixture' })
const call = (actor, project) => (path, data, status) =>
  actor.project(project, path, { operationId: crypto.randomUUID(), ...data }, status)
const route = (t, action) => 'tickets/' + t.id + '/' + action

async function fixture(server) {
  const owner = connection(server)
  const admin = await owner.request('setup', credentials('管理员'))
  const project = await owner.request('projects', { name: '产品' })
  const post = call(owner, project)
  const people = {}
  for (const role of ['dispatcher', 'reviewer', 'viewer']) {
    const { id } = await owner.request('users', credentials(role))
    const actor = connection(server)
    await actor.request('login', credentials(role))
    people[role] = { id, post: call(actor, project), board: () => actor.board(project) }
    if (role !== 'dispatcher') await post('grants', { subjectType: 'user', subjectId: id, role })
  }
  const team = await owner.request('teams', { name: '执行团队', memberIds: [people.dispatcher.id] })
  await post('grants', { subjectType: 'team', subjectId: team.id, role: 'dispatcher' })
  return { owner, admin, project, board: () => owner.board(project), post, team, ...people }
}

test('batch children inherit the parent scope and goal atomically with replay protection', async () => {
  await using server = space()
  const { owner, post, board, viewer } = await fixture(server)
  const goal = await post('goals', { title:'交付' })
  const old = await post('tickets',{title:'已有待办'})
  const ref = {id:old.id,version:old.version}
  const request = {operationId:'batch',title:'新版安装说明',goalId:goal.id,
    children:[{title:'下载'}, {title:'验证'}, ref]}
  const parent = await post('tickets',request)
  expect(await post('tickets',request)).toEqual(parent)
  const snapshot = await board()
  const saved = snapshot.tickets.filter(t => t.parentId === parent.id)
  expect(saved).toHaveLength(3)
  expect(saved.filter(t => t.goalId === goal.id).map(t => t.title).sort()).toEqual(['下载','验证'])
  expect(snapshot.workIndex.find(t => t.id === parent.id).childCount).toBe(3)
  const path = route(parent,'children')
  const batch = { version:parent.version, children:[{title:'发布'}] }
  await viewer.post(path, batch, 403)
  await post(path,{ ...batch, version:parent.version + 1 },409)
  await post(path,{ ...batch, children:[{title:'回滚'},ref] },409)
  await post(path,{ ...batch, children:[{title:'回滚'}, {title:'回滚'}] },400)
  await post(path,{ ...batch, children:[{title:'回滚'}, {title:'无效', dispatch:{}}] },400)
  await post(path,{ ...batch, children:Array.from({length:33},(_,i)=>({title:String(i)})) },400)
  expect((await board()).tickets).toHaveLength(4)
  const result = await post(path,{ ...batch, operationId:'append' })
  expect(await post(path,{ ...batch, operationId:'append' })).toEqual(result)
  expect(result.childIds).toHaveLength(1)
  const shared = await owner.request('workspace/tickets', {operationId:'root',title:'工作空间',
    children:[{title:'公开说明'}]})
  const append = 'workspace/' + route(shared,'children')
  await owner.request(append,{operationId:'foreign',version:1,children:[{title:'回滚'}, {id:parent.id,version:1}]},404)
  await owner.request('workspace/tickets',{operationId:'foreign-parent',title:'回滚父单',children:[{id:parent.id,version:1}]},404)
  await owner.request(append,{operationId:'valid',version:1,children:[{title:'链接'}]})
  const workspace = await owner.request('board?scope=workspace')
  expect(workspace.tickets).toHaveLength(3)
  expect(workspace.tickets.filter(t=>t.parentId === shared.id)).toHaveLength(2)
})

test('following and reading are personal across projects, including team-only and viewer grants', async () => {
  await using server = space()
  const { owner, post, board, project, viewer, dispatcher, team } = await fixture(server)
  const ticket = await post('tickets', { title: '个人阅读状态' })
  const other = await owner.request('projects', { name: '另一个项目' })
  const follow = route(ticket, 'follow'), read = route(ticket, 'read')
  const initial = { subscribed: false, unread: true }
  expect((await board()).ticketActions[ticket.id]).toMatchObject(initial)
  await viewer.post(follow, { subscribed: true, actor: dispatcher.id }, 400)
  await viewer.post(read, { version: 1, userId: dispatcher.id }, 400)
  expect(await viewer.post(follow, { subscribed: true })).toEqual({ subscribed: true, unread: true })
  expect(await viewer.post(read, { version: 1 })).toEqual({ subscribed: true, unread: false })
  expect((await viewer.board()).workIndex[0]).toMatchObject({ subscribed: true, unread: false })
  expect((await owner.board(other)).workIndex[0]).toMatchObject(initial)
  await owner.project(other, follow, { subscribed: true }, 404)
  await owner.project(other, read, { version: 1 }, 404)
  await connection(server).project(project, read, { version: 1 }, 401)
  expect(await dispatcher.post(read, { version: 1 })).toEqual({ subscribed: false, unread: false })
  await dispatcher.post(follow, { subscribed: true })
  const member = connection(server)
  await member.request('login', credentials('dispatcher'))
  const own = await member.request('projects', { name: '成员空间' })
  expect((await member.board(own)).workIndex[0]).toMatchObject({ subscribed: true, unread: false })
  await owner.request('teams', { ...team, memberIds: [] })
  expect((await member.board(own)).workIndex).toEqual([])
  await member.board(project, 404)
  await dispatcher.post(read, { version: 1 }, 404)
  await dispatcher.post(follow, { subscribed: false }, 404)
  expect(await viewer.post(follow, { subscribed: false })).toEqual({ subscribed: false, unread: false })
})

test('legacy tickets start unread and delayed read receipts never clear newer deliveries or regress', async () => {
  await using server = space()
  const { owner, project, post, board } = await fixture(server)
  const ticket = await post('tickets', { title: '迁移前的工单', acceptance: '附结果' })
  await server.restart(db => db.exec('DROP TABLE IF EXISTS ticket_subscriptions'))
  const follow = route(ticket, 'follow'), read = route(ticket, 'read')
  const before = await board()
  expect(before.workIndex[0]).toMatchObject({ subscribed: false, unread: true })
  for (const version of [0, 1.5, '1']) await post(read, { version }, 400)
  await post(read, { version: 2 }, 409)
  await post(follow, { subscribed: 1 }, 400)
  await owner.project(project, follow, { subscribed: true })
  expect(await owner.project(project, read, { version: 1 })).toEqual({ subscribed: true, unread: false })
  const opened = await board()
  expect(opened.tickets).toEqual(before.tickets)
  expect(opened.activity).toEqual(before.activity)
  await post(route(ticket, 'comment'), { version: 1, body: '同一版本的评论' })
  expect((await board()).ticketActions[ticket.id].unread).toBe(false)
  await post(route(ticket, 'submit'), { version: 1, summary: '首轮交付' })
  expect(await post(read, { version: 1 })).toEqual({ subscribed: true, unread: true })
  expect((await board()).ticketActions[ticket.id]).toMatchObject({ subscribed: true, unread: true })
  await post(read, { version: 2 })
  expect(await post(read, { version: 1 })).toEqual({ subscribed: true, unread: false })
  await server.restart()
  const done = await board()
  expect(done.workIndex[0]).toMatchObject({ subscribed: true, unread: false, status: 'review' })
  expect(done.ticketActions[ticket.id]).toMatchObject({ subscribed: true, unread: false })
})

test('manual delivery with role checks, concurrent edits, immutable evidence and a second round survives restart', async () => {
  await using server = space()
  const { post, board, dispatcher, reviewer, viewer } = await fixture(server)
  const draft = await post('tickets', { title: '整理标准' })
  await post(route(draft, 'submit'), { version: 1, summary: '草稿' }, 409)
  await post(route(draft, 'dispatch'), { version: 1 }, 409)
  const edit = { operationId: 'edit', assigneeId: dispatcher.id, acceptance: '附测试', priority: 'urgent',
    version: 1, dueDate: '2028-02-29', description: '跨年测试' }
  const updated = await post(route(draft, 'edit'), edit)
  expect(updated).toMatchObject({ version: 2, assigneeName: 'dispatcher', dueDate: edit.dueDate })
  expect(await post(route(draft, 'edit'), edit)).toEqual(updated)
  await post(route(draft, 'edit'), { version: 1, title: '过时' }, 409)
  await post(route(draft, 'edit'), { ...edit, version: 2 }, 409)
  const comment = { body: '先给出用例', version: 2, operationId: 'comment' }
  await viewer.post(route(draft, 'comment'), comment, 403)
  await viewer.post(route(draft, 'edit'), edit, 403)
  await reviewer.post(route(draft, 'comment'), comment)
  await reviewer.post(route(draft, 'comment'), comment)
  const input = { version: 2, summary: '首轮正文', source: 'commit abc123', operationId: 'deliver' }
  await post(route(draft, 'submit'), input, 403)
  await reviewer.post(route(draft, 'submit'), input, 403)
  const delivery = await dispatcher.post(route(draft, 'submit'), input)
  expect(delivery).toMatchObject({ kind: 'human', submitterId: dispatcher.id, generation: 1, status: 'review',
    requirements: { acceptance: edit.acceptance, version: 2 } })
  expect(await dispatcher.post(route(draft, 'submit'), input)).toEqual(delivery)
  expect((await reviewer.board()).reviews[0]).toMatchObject({ kind: 'human', botName: 'dispatcher' })
  await post(route(draft, 'edit'), { version: 3, title: '中途改动' }, 409)
  await dispatcher.post(route(draft, 'review'), { version: 3, decision: 'accept' }, 403)
  await reviewer.post(route(draft, 'review'), { version: 3, decision: 'rework', note: '缺少复现方式' })
  await dispatcher.post(route(draft, 'edit'), { version: 4, acceptance: '附测试和复现命令' })
  await dispatcher.post(route(draft, 'submit'), { version: 5, summary: '复测通过' })
  await reviewer.post(route(draft, 'review'), { version: 3, decision: 'accept' }, 409)
  await reviewer.post(route(draft, 'review'), { version: 6, decision: 'accept' })
  await server.restart()
  const done = await board()
  expect(done.assignments).toMatchObject([
    { summary: input.summary, source: input.source, requirements: { acceptance: '附测试' }, decision: 'rework' },
    { generation: 2, requirements: { acceptance: '附测试和复现命令' }, decision: 'accept' },
  ])
  expect(done.activity.map(e => e.kind)).toEqual(['created', 'edited', 'comment', 'edited'])
  expect(done.ticketActions[draft.id].canEdit).toBe(false)
  expect(done.tickets[0].status).toBe('accepted')
  expect(done.devices).toEqual([])
})

test('dependencies are acyclic and project scoped, and block both execution paths until accepted', async () => {
  await using server = space()
  const { owner, post, board, reviewer, project, viewer } = await fixture(server)
  const other = await owner.request('projects', { name: '其它' })
  const foreign = await call(owner, other)('tickets', { title: '隔离' })
  const goal = await call(owner, other)('goals', { title: '其它目标' })
  const a = await post('tickets', { title: '规格', acceptance: '清单' })
  const b = await post('tickets', { title: '实现', acceptance: '测试', dependencyIds: [a.id] })
  const c = await post('tickets', { title: '验收', dependencyIds: [b.id] })
  await post(route(a, 'edit'), { version: 1, dependencyIds: [a.id] }, 409)
  await post(route(a, 'edit'), { version: 1, dependencyIds: [c.id] }, 409)
  await post(route(a, 'edit'), { version: 1, dependencyIds: [foreign.id] }, 404)
  await post(route(a, 'edit'), { version: 1, goalId: goal.id }, 404)
  await post(route(a, 'comment'), { version: 1, body: '内部讨论' })
  await post(route(a, 'submit'), { version: 1, summary: '人工清单内容' })
  expect((await board()).ticketActions[b.id].blockedBy).toEqual([a.id])
  await post(route(b, 'submit'), { version: 1, summary: '跳过前置' }, 409)
  const { code } = await post('pair', {})
  const { deviceId, token } = await connection(server).client('register', { code, name: '开发', workspace: '工程', harness: 'ACP' })
  const bot = await post('bots', { name: '开发', deviceId, instructions: '按当前工单执行' })
  const start = { version: 1, botId: bot.id, botRevision: 1 }
  await post(route(b, 'dispatch'), start, 409)
  await reviewer.post(route(a, 'review'), { version: 2, decision: 'accept' })
  expect((await board()).ticketActions[b.id].blockedBy).toEqual([])
  const assigned = await post(route(b, 'dispatch'), start)
  expect(assigned.requirements).toMatchObject({ version: 1, acceptance: '测试', dependencyIds: [a.id] })
  const { job } = await connection(server, token).client('poll')
  expect(job.prompt).not.toContain('人工清单内容')
  expect(job.prompt).not.toContain('内部讨论')
  expect(JSON.stringify(await owner.board(other))).not.toContain('内部讨论')
  expect((await viewer.board()).ticketActions[a.id].canComment).toBe(false)
  expect((await owner.board(project)).activity.some(row => row.actorName === '管理员')).toBe(true)
})

test('assignees require live project access and losing the last access path releases open work', async () => {
  await using server = space()
  const { owner, admin, team, post, board, dispatcher, reviewer, viewer } = await fixture(server)
  const t = await post('tickets', { title: '编写说明', assigneeId: dispatcher.id })
  for (const assigneeId of [viewer.id, reviewer.id, 'unknown']) await post('tickets', { title: '无权限', assigneeId }, 409)
  for (const data of [{ dueDate: '2027-02-29' }, { priority: 'surprise' }, { dependencyIds: [t.id, t.id] }])
    await post('tickets', { title: '无效', ...data }, 400)
  expect((await dispatcher.board()).members.map(m => m.id).sort()).toEqual([admin.id, dispatcher.id].sort())
  await post('grants', { subjectId: dispatcher.id, subjectType: 'user', role: 'dispatcher' })
  await owner.request('teams', { ...team, memberIds: [] })
  expect((await board()).tickets[0].assigneeId).toBe(dispatcher.id)
  expect((await board()).triage).toEqual([])
  await post('grants', { subjectId: dispatcher.id, subjectType: 'user', role: null })
  expect((await board()).tickets[0]).toMatchObject({ assigneeId: null, version: 2 })
  expect((await board()).triage.map(row => row.id)).toEqual([t.id])
  expect((await board()).activity.at(-1).actorId).toBeNull()
  await owner.request('teams', team)
  expect((await dispatcher.board()).tickets[0].assigneeId).toBeNull()
  await post(route(t, 'edit'), { version: 1, assigneeId: dispatcher.id }, 409)
})

test('parent links are project scoped, acyclic and independent of execution dependencies', async () => {
  await using server = space()
  const { post, board, owner, viewer } = await fixture(server)
  const other = await owner.request('projects', { name: '其它' })
  const foreign = await call(owner, other)('tickets', { title: '外部任务' })
  const root = await post('tickets', { title: '发布' })
  for (const parentId of ['', '  ', 2, [root.id]]) await post('tickets', { title: '子工单', parentId }, 400)
  await post('tickets', { title: '子工单', parentId: foreign.id }, 404)
  const child = await post('tickets', { title: '实现', parentId: root.id, acceptance: '测试通过' })
  const leaf = await post('tickets', { title: '细节', parentId: child.id })
  await post(route(root, 'edit'), { version: 1, parentId: foreign.id }, 404)
  await post(route(root, 'edit'), { version: 1, parentId: root.id }, 409)
  await post(route(root, 'edit'), { version: 1, parentId: leaf.id }, 409)
  await viewer.post(route(leaf, 'edit'), { version: 1, parentId: null }, 403)
  const updated = await post(route(root, 'edit'), { version: 1, title: '正式发布', dependencyIds: [child.id] })
  const progress = async t => (await viewer.board()).workIndex.find(row => row.id === t.id)
  expect(await progress(root)).toMatchObject({ parentId: null, parentTitle: null, childCount: 1, childAccepted: 0, version: 2 })
  expect(await progress(child)).toMatchObject({ parentId: root.id, parentTitle: updated.title, childCount: 1, childAccepted: 0 })
  expect((await board()).ticketActions[child.id].blockedBy).toEqual([])
  const delivery = await post(route(child, 'submit'), { version: 1, summary: '已完成' })
  expect(delivery.requirements).not.toHaveProperty('parentId')
  expect((await progress(root)).childAccepted).toBe(0)
  await post(route(child, 'review'), { version: 2, decision: 'accept' })
  await server.restart()
  expect(await progress(root)).toMatchObject({ version: 2, childCount: 1, childAccepted: 1 })
  expect((await board()).ticketActions[root.id].blockedBy).toEqual([])
  const edit = { operationId: 'move', version: 1, parentId: root.id }
  const moved = await post(route(leaf, 'edit'), edit)
  expect(await post(route(leaf, 'edit'), edit)).toEqual(moved)
  expect(await progress(root)).toMatchObject({ childCount: 2, childAccepted: 1 })
  expect((await progress(child)).childCount).toBe(0)
  await post(route(leaf, 'edit'), { version: 1, parentId: null }, 409)
  await post(route(leaf, 'edit'), { version: 2, parentId: null })
  expect(await progress(leaf)).toMatchObject({ parentId: null, parentTitle: null, version: 3 })
  expect((await progress(root)).childCount).toBe(1)
  expect((await board()).activity.at(-1).body).toBe('更新了父工单')
  await post('grants', { subjectType: 'user', subjectId: viewer.id, role: null })
  await viewer.post(route(root, 'edit'), { version: 2, parentId: null }, 404)
})

test('ticket dates and labels validate on creation and partial edits without dropping prior planning fields', async () => {
  await using server = space()
  const owner = connection(server)
  await owner.request('setup', credentials('管理员'))
  const project = await owner.request('projects', { name: '项目' })
  const post = call(owner, project)
  const data = { title: '规划', startDate: '2028-02-29', dueDate: '2028-02-29', labels: [' 规划 ', '字'.repeat(24)] }
  const invalid = [
    { startDate: '2027-02-29' }, { startDate: '2028-03-01' }, { dueDate: '2028-02-28' },
    { labels: null }, { labels: '标签' }, { labels: [null] }, { labels: [' '] }, { labels: ['字'.repeat(25)] },
    { labels: ['重复', ' 重复 '] }, { labels: Array.from({ length: 13 }, (_, i) => String(i)) },
  ]
  for (const change of invalid) await post('tickets', { ...data, ...change }, 400)
  const ticket = await post('tickets', data)
  expect(ticket).toMatchObject({ number: 1, labels: ['规划', '字'.repeat(24)] })
  const edit = route(ticket, 'edit')
  for (const change of invalid) await post(edit, { version: 1, ...change }, 400)
  const labels = Array.from({ length: 12 }, (_, i) => '标签' + i)
  expect(await post(edit, { version: 1, labels })).toMatchObject({ labels, startDate: data.startDate, version: 2 })
  await post(edit, { version: 1, startDate: null }, 409)
  expect(await post(edit, { version: 2, startDate: null, labels: [] })).toMatchObject({
    version: 3, labels: [], startDate: null, dueDate: data.dueDate })
  const board = await owner.board(project)
  expect(board.activity.map(e => e.body)).toEqual(['创建了工单', '更新了标签', '更新了开始日期、标签'])
})

test('a workspace ticket retains identity and assignment defaults after restart', async () => {
  await using server = space()
  const owner = connection(server)
  await owner.request('setup', credentials('管理员'))
  const project = await owner.request('projects', { name: '新项目' })
  const post = call(owner, project)
  const t = await post('tickets', { title: '待分配工单', acceptance: '可验收' })
  await server.restart()
  const state = await owner.board(project)
  expect(state.triage).toMatchObject([{ id: t.id, version: 1, priority: 'none', labels: [], columnId: 'backlog',
    columnName: '待办', dueDate: null, hasAcceptance: true }])
  expect(state.ticketActions[t.id].needsTriage).toBe(true)
  expect(state.tickets[0]).toMatchObject({ labels: [], startDate: null, parentId: null })
  expect(state.workIndex[0]).toMatchObject({ creatorId: state.user.id, creatorName: state.user.name, labels: [], startDate: null,
    priority: 'none', dependencyCount: 0, parentId: null, parentTitle: null, childCount: 0, childAccepted: 0 })
  await post(route(t, 'triage'), { version: 1, decision: 'defer' })
  expect((await owner.board(project)).triage).toEqual([])
})

test('triage is a minimal cross-project inbox restricted to current dispatchers', async () => {
  await using server = space()
  const { post, owner, project, dispatcher, reviewer, viewer } = await fixture(server)
  const other = await owner.request('projects', { name: '保密' })
  const t = await post('tickets', { title: '整理报告', description: '内部说明', acceptance: '附件齐全',
    priority: 'high', dueDate: '2028-02-29', labels: ['报告'], columnId: 'planning', triageDeferred: true })
  const hidden = await call(owner, other)('tickets', { title: '其他项目' })
  const entry = { projectId: project.id, id: t.id, number: t.number, title: t.title, updatedAt: t.updatedAt,
    version: t.version, priority: t.priority, labels: ['报告'], columnId: 'planning', columnName: '待规划',
    dueDate: t.dueDate, hasAcceptance: true }
  const portfolio = await owner.board(other)
  expect(portfolio.triage).toHaveLength(2)
  expect(portfolio.triage).toContainEqual(entry)
  expect(portfolio.triage.find(row => row.id === hidden.id)).toMatchObject({
    hasAcceptance: false, dueDate: null, priority: 'none', labels: [], columnId: 'backlog', columnName: '待办' })
  expect(JSON.stringify(portfolio)).not.toContain('附件齐全')
  expect((await dispatcher.board()).triage).toEqual([entry])
  expect((await dispatcher.board()).ticketActions[t.id].needsTriage).toBe(true)
  const decision = { version: t.version, decision: 'defer' }
  for (const member of [viewer, reviewer]) {
    const board = await member.board()
    expect(board.triage).toEqual([])
    expect(board.ticketActions[t.id].needsTriage).toBe(false)
    await member.post(route(t, 'triage'), decision, 403)
  }
  await dispatcher.post(route(hidden, 'triage'), decision, 404)
})

test('triage classifies and defers atomically without moving or assigning the ticket', async () => {
  await using server = space()
  const { post, board, dispatcher, viewer } = await fixture(server)
  const t = await post('tickets', { title: '排查缺陷', columnId: 'blocked', labels: ['旧标签'], priority: 'low' })
  const path = route(t, 'triage')
  const input = { operationId: 'classify', version: 1, decision: 'defer', labels: [' 缺陷 ', 'UI'], priority: 'urgent' }
  await viewer.post(path, input, 403)
  for (const bad of [{ priority: 'wrong' }, { labels: ['重复', ' 重复'] }, { labels: null }, { labels: ['过'.repeat(25)] }]) {
    await dispatcher.post(path, { ...input, ...bad }, 400)
  }
  const before = await board()
  expect(before.triage).toMatchObject([{ id: t.id, labels: ['旧标签'], priority: 'low', version: 1 }])
  expect(before.activity).toHaveLength(1)
  const saved = await dispatcher.post(path, input)
  expect(saved).toMatchObject({ id: t.id, version: 2, status: 'backlog', columnId: 'blocked', priority: 'urgent',
    labels: ['缺陷', 'UI'], triageDeferred: true, assigneeId: null })
  expect(await dispatcher.post(path, input)).toEqual(saved)
  await dispatcher.post(path, { ...input, labels: [] }, 409)
  await post(path, { ...input, priority: 'none' }, 409)
  const after = await board()
  expect(after.triage).toEqual([])
  expect(after.activity).toHaveLength(2)
  expect(after.activity[1]).toMatchObject({ version: 2, actorId: dispatcher.id, body: '更新了优先级、标签，保留在待办，暂不分配' })
  const expected = { labels: saved.labels, priority: 'urgent', columnId: 'blocked', columnName: '已阻塞' }
  expect(after.workIndex[0]).toMatchObject(expected)
  await post(path, { version: 2, decision: 'return' })
  expect((await board()).triage).toMatchObject([expected])
  const cleared = await post(path, { version: 3, decision: 'defer', labels: [] })
  expect(cleared).toMatchObject({ labels: [], priority: 'urgent', version: 4 })
})

test('triage deferral preserves the planning column, versions and activity across restart', async () => {
  await using server = space()
  const { post, board, dispatcher, owner, team } = await fixture(server)
  const t = await post('tickets', { title: '讨论范围', columnId: 'planning' })
  const path = route(t, 'triage')
  const input = { operationId: 'later', version: 1, decision: 'defer' }
  await post(path, { ...input, decision: 'invalid' }, 400)
  const deferred = await dispatcher.post(path, input)
  expect(deferred).toMatchObject({ id: t.id, status: 'backlog', columnId: 'planning', version: 2 })
  expect(await dispatcher.post(path, input)).toEqual(deferred)
  await dispatcher.post(path, { ...input, decision: 'return' }, 409)
  await post(path, { decision: 'return', version: 1 }, 409)
  expect(await post(path, { decision: 'defer', version: 2 })).toEqual(deferred)
  await post(route(t, 'edit'), { title: '确认范围', version: 2 })
  await server.restart()
  const state = await board()
  expect(state.triage).toEqual([])
  expect(state.ticketActions[t.id].needsTriage).toBe(false)
  expect(state.activity).toHaveLength(3)
  expect(state.activity[1]).toMatchObject({ actorId: dispatcher.id, ticketId: t.id, version: 2, kind: 'edited' })
  expect(await dispatcher.post(path, input)).toEqual(deferred)
  expect(await post(path, { version: 3, decision: 'return' })).toMatchObject({
    version: 4, status: 'backlog', columnId: 'planning', title: '确认范围' })
  expect((await board()).triage.map(row => row.id)).toEqual([t.id])
  expect((await board()).activity.at(-1).body).toContain('待分配')
  await owner.request('teams', { ...team, memberIds: [] })
  await dispatcher.post(path, input, 404)
})

test('assignment, dispatch and human delivery consume a deferral and return unowned work to triage', async () => {
  await using server = space()
  const { post, board, dispatcher, reviewer } = await fixture(server)
  const { code } = await post('pair', {})
  const { deviceId } = await connection(server).client('register', { code, name: '开发', workspace: '工程', harness: 'ACP' })
  const bot = await post('bots', { name: '开发', deviceId, instructions: '按工单交付' })
  const t = await post('tickets', { title: '开发', acceptance: '可用' })
  const triage = route(t, 'triage')
  const queue = async () => (await board()).triage.map(row => row.id)
  await post(triage, { version: 1, decision: 'defer' })
  await post(route(t, 'edit'), { version: 2, assigneeId: dispatcher.id })
  await post(triage, { version: 3, decision: 'return' }, 409)
  await post(route(t, 'edit'), { version: 3, assigneeId: null })
  expect(await queue()).toEqual([t.id])
  await post(triage, { version: 4, decision: 'defer' })
  await post(route(t, 'dispatch'), { version: 5, botId: bot.id, botRevision: bot.revision })
  expect(await queue()).toEqual([])
  await post(triage, { version: 6, decision: 'return' }, 409)
  await post(route(t, 'cancel'), { version: 6 })
  expect(await queue()).toEqual([t.id])
  await post(triage, { version: 7, decision: 'defer' })
  await post(route(t, 'submit'), { version: 8, summary: '初稿' })
  expect(await queue()).toEqual([])
  await post(triage, { version: 9, decision: 'return' }, 409)
  await reviewer.post(route(t, 'review'), { version: 9, decision: 'rework', note: '补充用例' })
  expect(await queue()).toEqual([t.id])
  await post(route(t, 'submit'), { version: 10, summary: '已补充' })
  await reviewer.post(route(t, 'review'), { version: 11, decision: 'accept' })
  await post(triage, { version: 12, decision: 'return' }, 409)
  expect(await queue()).toEqual([])
})

test('description-only tickets use the entire trimmed short line as their title', async () => {
  await using server = space()
  const { post, board } = await fixture(server)
  const description = '看板切换项目后筛选条件丢失'
  const ticket = await post('tickets', { description: '  ' + description + '  ' })
  expect(ticket).toMatchObject({ title: description, description })
  expect((await board()).tickets[0]).toMatchObject({ id: ticket.id, title: description, description })
  const short = '看板筛选丢失。切换项目后可以复现。'
  expect(await post('tickets', { description: short })).toMatchObject({ title: short, description: short })
})

test('long and multiline descriptions use the first sentence of the first line and retain all details', async () => {
  await using server = space()
  const { post } = await fixture(server)
  for (const details of ['切换项目后筛选条件被重置。'.repeat(6), '列表正常。\n  第二行保留缩进\n第三行']) {
    const description = '看板筛选丢失。' + details
    const ticket = await post('tickets', { description: '  ' + description + '  ' })
    expect(ticket.title).toMatch(/^看板筛选丢失。?$/)
    expect(ticket.description).toBe(description)
  }
  const description = '切换项目后保留筛选条件\r\n  列表也需要保留。'
  expect(await post('tickets', { title: '   ', description })).toMatchObject({
    title: '切换项目后保留筛选条件', description })
})

test('automatic titles count 60 Unicode code points without splitting an emoji', async () => {
  await using server = space()
  const { post } = await fixture(server)
  const exact = '甲'.repeat(58) + '。🚀'
  expect(await post('tickets', { description: exact })).toMatchObject({ title: exact, description: exact })
  const title = '甲'.repeat(59) + '🚀'
  const description = title + '乙'
  const ticket = await post('tickets', { description })
  expect(ticket).toMatchObject({ title, description })
  expect(Array.from(ticket.title)).toHaveLength(60)
})

test('explicit titles take precedence and title-only tickets remain valid', async () => {
  await using server = space()
  const { post, dispatcher } = await fixture(server)
  const title = '恢复筛选设置'
  const description = '看板切换项目后筛选条件丢失。\n请保留已选条件。'
  const acceptance = '切换项目后筛选条件不变'
  const ticket = await post('tickets', { title: '  ' + title + '  ', description, acceptance, assigneeId: dispatcher.id })
  expect(ticket).toMatchObject({ title, description, acceptance, assigneeId: dispatcher.id })
  expect(await post('tickets', { title })).toMatchObject({ title })
})

test('blank tickets are rejected and editing cannot clear or regenerate an existing title', async () => {
  await using server = space()
  const { post, board } = await fixture(server)
  await post('tickets', {}, 400)
  await post('tickets', { title: '  ', description: ' \n\t ' }, 400)
  await post('tickets', { description: '   ' }, 400)
  const title = '手填标题'
  const description = '已有描述'
  const ticket = await post('tickets', { title, description })
  const path = route(ticket, 'edit')
  await post(path, { version: ticket.version, title: '   ' }, 400)
  await post(path, { version: ticket.version, title: '', description: '替换描述' }, 400)
  expect((await board()).tickets).toMatchObject([
    { id: ticket.id, version: ticket.version, title, description },
  ])
  const updated = await post(path, { version: ticket.version, description: '更新后的描述' })
  expect(updated).toMatchObject({ title, description: '更新后的描述', version: ticket.version + 1 })
})
