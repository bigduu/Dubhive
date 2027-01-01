import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-columns-'))
  const start = () => createServer({ home, port: 0 })
  let server = start()
  return {
    get url() { return server.url },
    async restart() {
      await server.stop()
      server = start()
    },
    async [Symbol.asyncDispose]() {
      await server.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

const credentials = name => ({ name, password: 'board-column-tests' })
const column = name => ({ id: 'custom-' + crypto.randomUUID(), name, stage: 'backlog', hidden: false, builtin: false })
const ticket = (title, columnId) => ({ operationId: title, title, columnId, acceptance: '提交核对记录' })

async function fixture(server) {
  const owner = connection(server)
  await owner.request('setup', credentials('管理员'))
  const project = await owner.request('projects', { name: '发布' })
  const read = () => owner.board(project)
  const post = (path, data, status) => owner.project(project, path, data, status)
  const { boardColumns: defaults, columnRevision } = await read()
  expect(columnRevision).toBe(0)
  return { owner, project, post, read, defaults }
}

test('only current project managers can change the shared order, including on receipt replay', async () => {
  await using server = workspace()
  const { owner, project, read, defaults } = await fixture(server)
  const other = await owner.request('projects', { name: '独立项目' })
  const account = await owner.request('users', credentials('协作者'))
  const member = connection(server)
  await member.request('login', credentials(account.name))
  const grant = role => owner.project(project, 'grants', { subjectType: 'user', subjectId: account.id, role })
  const columns = [column('待复测'), ...defaults.toReversed().map(c => c.id === 'planning'
    ? { ...c, name: '规划池', hidden: true } : c)]
  const command = { operationId: 'layout', revision: 0, columns }
  const save = (status, patch) => member.project(project, 'columns', { ...command, ...patch }, status)
  await save(404)
  for (const role of ['viewer', 'dispatcher', 'reviewer']) {
    await grant(role)
    await save(403)
  }
  await grant('owner')
  const [first, retry] = await Promise.all([save(), save()])
  expect(first).toEqual({ revision: 1, moved: 0 })
  expect(retry).toEqual(first)
  await save(409, { operationId: 'stale' })
  await save(409, { revision: 1, columns: defaults })
  await grant('viewer')
  await save(403)
  await member.project(other, 'columns', command, 404)
  expect((await owner.board(other)).boardColumns).toEqual(defaults)
  await owner.project(other, 'tickets', ticket('跨项目', columns[0].id), 409)
  await server.restart()
  expect((await read()).boardColumns).toEqual(columns)
  expect((await member.board(project)).columnRevision).toBe(1)
  expect((await member.board(project)).boardColumns).toEqual(columns)
  expect((await owner.board(other)).columnRevision).toBe(0)
})

test('system stages are fixed and invalid layouts cannot replace the last valid board', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  expect(defaults.map(c => c.id)).toEqual(['planning', 'backlog', 'queued', 'running', 'review', 'blocked', 'accepted'])
  const manual = column('Triage')
  for (const columns of [
    defaults.filter(c => c.id !== 'backlog'),
    defaults.map(c => ({ ...c, hidden: true })),
    defaults.map(c => c.id === 'accepted' ? { ...c, stage: 'backlog' } : c),
    [...defaults, { ...manual, stage: 'accepted' }],
    [...defaults, { ...manual, id: 'fake' }],
    [...defaults, manual, { ...manual, name: '其他列' }],
    [...defaults, manual, column('triage')],
  ]) await post('columns', { operationId: 'check', revision: 0, columns }, 400)
  expect((await read()).boardColumns).toEqual(defaults)
  await post('columns', { operationId: 'check', revision: 0, columns: [...defaults, { ...manual, builtin: true }] })
  expect((await read()).boardColumns.at(-1)).toEqual(manual)
  for (const id of ['queued', 'running', 'review', 'accepted', 'missing']) {
    await post('tickets', ticket('无效目标', id), 409)
  }
  const regular = await post('tickets', { ...ticket('普通工单'), status: 'accepted' })
  expect(regular).toMatchObject({ status: 'backlog', columnId: 'backlog' })
  expect((await read()).ticketOrder.backlog.ids).toEqual([regular.id])
})

test('hiding preserves tickets and deleting a manual column moves only planning tickets to backlog once', async () => {
  await using server = workspace()
  const { owner, post, read, defaults } = await fixture(server)
  const lane = column('等待材料')
  const columns = [lane, ...defaults]
  const add = { operationId: 'add', revision: 0, columns }
  await post('columns', add)
  const first = await post('tickets', ticket('核对材料', lane.id))
  const second = await post('tickets', ticket('对照日期', lane.id))
  const other = await owner.request('projects', { name: '同列名项目' })
  await owner.project(other, 'columns', add)
  const isolated = await owner.project(other, 'tickets', ticket('核对材料', lane.id))
  await post('columns', { operationId: 'hide', revision: 1, columns: [...defaults, { ...lane, hidden: true }] })
  const hidden = await read()
  expect(hidden.tickets).toEqual([first, second])
  expect(hidden.ticketOrder[lane.id].ids).toEqual([second.id, first.id])
  await post('tickets', ticket('已隐藏的目标', lane.id), 409)
  const remove = { operationId: 'remove', revision: 2, columns: defaults }
  const receipt = await post('columns', remove)
  expect(receipt).toEqual({ revision: 3, moved: 2 })
  await server.restart()
  expect(await post('columns', remove)).toEqual(receipt)
  expect(await post('columns', add)).toEqual({ revision: 1, moved: 0 })
  const board = await read()
  expect(board.columnRevision).toBe(3)
  expect(board.ticketOrder).not.toHaveProperty(lane.id)
  expect(board.ticketOrder.backlog.ids).toEqual([second.id, first.id])
  for (const t of board.tickets) expect(t).toMatchObject({ columnId: 'backlog', status: 'backlog', version: 2 })
  await post('tickets', ticket('过期目标', lane.id), 409)
  expect((await owner.board(other)).tickets).toEqual([isolated])
})

test('default placement uses a custom column listed first when backlog is hidden', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const lane = column('待分拣')
  const columns = [lane, ...defaults.map(c => ({ ...c, hidden: c.id === 'backlog' }))]
  await post('columns', { operationId: 'layout', revision: 0, columns })
  const created = await post('tickets', ticket('默认目标'))
  expect(created).toMatchObject({ status: 'backlog', columnId: lane.id })
  expect((await read()).ticketOrder[lane.id].ids).toEqual([created.id])
})

test('default placement falls back to backlog when all manual columns are hidden and execution columns remain visible', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const columns = [column('待分拣'), ...defaults].map(c => ({ ...c, hidden: c.stage === 'backlog' }))
  await post('columns', { operationId: 'hide-manual', revision: 0, columns })
  const created = await post('tickets', ticket('默认目标'))
  expect(created).toMatchObject({ status: 'backlog', columnId: 'backlog' })
  expect((await read()).ticketOrder.backlog.ids).toEqual([created.id])
})

test('default placement follows a visible planning column if backlog is hidden', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const columns = defaults.map(c => ({ ...c, hidden: c.id === 'backlog' }))
  await post('columns', { operationId: 'hide', revision: 0, columns })
  await post('tickets', ticket('旧窗口', 'backlog'), 409)
  const created = await post('tickets', ticket('默认目标'))
  expect(created).toMatchObject({ status: 'backlog', columnId: 'planning' })
  expect((await read()).ticketOrder.planning.ids).toEqual([created.id])
})

test('deletion preserves a pending review and both rework and cancellation require manual destinations', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const lane = column('初稿')
  const target = column('需补充')
  await post('columns', { operationId: 'add', revision: 0, columns: [lane, target, ...defaults] })
  const draft = await post('tickets', ticket('撰写说明', lane.id))
  const { code } = await post('pair', {})
  const { deviceId, token } = await connection(server).client('register', {
    code, name: '测试设备', workspace: '发布', harness: 'ACP',
  })
  const bot = await post('bots', { name: '助手', instructions: '核对版本', deviceId })
  const action = (verb, body, status) => post('tickets/' + draft.id + '/' + verb, body, status)
  const { id, generation } = await action('dispatch', {
    operationId: 'dispatch', version: draft.version, botId: bot.id, botRevision: bot.revision,
  })
  const { client } = connection(server, token)
  const claim = { id, generation, claimId: crypto.randomUUID() }
  await client('start', claim)
  await client('report', { ...claim, status: 'running', sessionId: 'session' })
  await client('report', { ...claim, status: 'completed', sessionId: 'session', summary: '说明初稿' })
  const { version } = (await read()).tickets[0]
  const columns = [target, ...defaults.map(c => ({ ...c, hidden: c.id === 'planning' }))]
  const removed = await post('columns', { operationId: 'delete', revision: 1, columns })
  expect(removed).toEqual({ revision: 2, moved: 0 })
  const review = { operationId: 'return', version, decision: 'rework', note: '补充日期' }
  for (const columnId of [lane.id, 'planning', 'accepted']) await action('review', { ...review, columnId }, 409)
  const pending = await read()
  expect(pending.tickets[0]).toMatchObject({ version, status: 'review', columnId: 'backlog' })
  expect(pending.ticketOrder.review.ids).toEqual([draft.id])
  expect(pending.assignments[0]).not.toHaveProperty('decision')
  const returned = await action('review', { ...review, columnId: target.id })
  expect(returned).toMatchObject({ status: 'backlog', columnId: target.id, version: version + 1 })
  expect((await read()).ticketOrder[target.id].ids).toEqual([draft.id])
  await action('dispatch', {
    operationId: 'reschedule', version: returned.version, botId: bot.id, botRevision: bot.revision,
    runAt: new Date(Date.now() + 60_000).toISOString(),
  })
  const booked = await read()
  expect(booked.ticketOrder.queued.ids).toEqual([draft.id])
  const cancel = { operationId: 'cancel', version: booked.tickets[0].version }
  for (const columnId of ['planning', 'review']) await action('cancel', { ...cancel, columnId }, 409)
  const cancelled = await action('cancel', { ...cancel, columnId: 'blocked' })
  expect(cancelled).toMatchObject({ status: 'backlog', columnId: 'blocked' })
  expect((await read()).ticketOrder.blocked.ids).toEqual([draft.id])
})

test('deleting a manual column moves tickets to planning when backlog is hidden', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const lane = column('待整理')
  await post('columns', { operationId: 'add', revision: 0, columns: [lane, ...defaults] })
  const created = await post('tickets', ticket('整理材料', lane.id))
  expect(created).toMatchObject({ status: 'backlog', columnId: lane.id })
  const columns = defaults.map(c => ({ ...c, hidden: c.id === 'backlog' }))
  const removed = await post('columns', { operationId: 'remove', revision: 1, columns })
  expect(removed).toEqual({ revision: 2, moved: 1 })
  const board = await read()
  expect(board.tickets[0]).toMatchObject({
    id: created.id, status: 'backlog', columnId: 'planning', version: created.version + 1,
  })
  expect(board.ticketOrder).not.toHaveProperty(lane.id)
  expect(board.ticketOrder.planning.ids).toEqual([created.id])
  expect(board.ticketOrder.backlog?.ids ?? []).toEqual([])
})

test('a not_started report returns a ticket to planning when backlog is hidden', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const columns = defaults.map(c => ({ ...c, hidden: c.id === 'backlog' }))
  await post('columns', { operationId: 'hide', revision: 0, columns })
  const created = await post('tickets', ticket('核对版本', 'blocked'))
  const { code } = await post('pair', {})
  const { deviceId, token } = await connection(server).client('register', {
    code, name: '测试设备', workspace: '发布', harness: 'ACP',
  })
  const bot = await post('bots', { name: '助手', instructions: '核对版本', deviceId })
  const { id, generation } = await post('tickets/' + created.id + '/dispatch', {
    operationId: 'dispatch', version: created.version, botId: bot.id, botRevision: bot.revision,
  })
  expect((await read()).ticketOrder.queued.ids).toEqual([created.id])
  const { client } = connection(server, token)
  await client('report', {
    id, generation, claimId: crypto.randomUUID(), status: 'not_started', notice: '设备未能启动任务',
  })
  const board = await read()
  expect(board.tickets[0]).toMatchObject({ id: created.id, status: 'backlog', columnId: 'planning' })
  expect(board.ticketOrder.planning.ids).toEqual([created.id])
  expect(board.ticketOrder.backlog?.ids ?? []).toEqual([])
  expect(board.ticketOrder.queued?.ids ?? []).toEqual([])
})

test('revoking a device returns its queued ticket to the first visible manual column in the updated layout', async () => {
  await using server = workspace()
  const { post, read, defaults } = await fixture(server)
  const created = await post('tickets', ticket('核对版本', 'backlog'))
  const { code } = await post('pair', {})
  const { deviceId } = await connection(server).client('register', {
    code, name: '测试设备', workspace: '发布', harness: 'ACP',
  })
  const bot = await post('bots', { name: '助手', instructions: '核对版本', deviceId })
  await post('tickets/' + created.id + '/dispatch', {
    operationId: 'dispatch', version: created.version, botId: bot.id, botRevision: bot.revision,
  })
  const queued = await read()
  expect(queued.tickets[0]).toMatchObject({ id: created.id, status: 'queued' })
  expect(queued.ticketOrder.queued.ids).toEqual([created.id])
  const lane = column('待分拣')
  const columns = [lane, ...defaults.map(c => ({ ...c, hidden: c.id === 'backlog' }))]
  await post('columns', { operationId: 'layout', revision: 0, columns })
  await post('devices/' + deviceId + '/revoke', {})
  const board = await read()
  expect(board.tickets[0]).toMatchObject({ id: created.id, status: 'backlog', columnId: lane.id })
  expect(board.ticketOrder[lane.id].ids).toEqual([created.id])
  expect(board.ticketOrder.backlog?.ids ?? []).toEqual([])
  expect(board.ticketOrder.queued?.ids ?? []).toEqual([])
})

test('entry rules confirm the exact target and move or dispatch in a single transaction', async () => {
  await using server = workspace()
  const { owner, post, project, defaults, read } = await fixture(server)
  const { user } = await read()
  const { code } = await post('pair', {})
  const { deviceId } = await owner.request('client/register', { code, workspace: 'demo', name: 'QA', harness: 'ACP' })
  const bot = await post('bots', { name: '检查员', instructions: '测试', deviceId })
  const workflow = await post('workflows', { operationId:'flow', name:'测试流程',
    steps:[{name:'检查',botId:bot.id,botRevision:bot.revision}] })
  const dev = { ...column('安排开发'), handoff:{kind:'lead'} }
  const qa = { ...column('测试'), handoff:{kind:'workflow',id:workflow.id,revision:workflow.revision} }
  const columns = [...defaults,dev,qa]
  await post('columns',{ operationId:'cols', revision:0, columns })
  const t = await post('tickets', ticket('交付'))
  const path = 'tickets/'+t.id+'/order'
  const move = async (src,to,handoff) => {
    const b = await read()
    return { operationId:crypto.randomUUID(), version:b.tickets[0].version, side:'after', anchorId:null,
      sourceRevision:b.ticketOrder[src].revision,revision:b.ticketOrder[to.id].revision,columnId:to.id,handoff }
  }
  const x=await move('backlog',dev,{kind:'lead',id:user.id})
  await post(path,{...x,handoff:{kind:'lead',id:'old'}},409)
  expect((await read()).tickets[0].columnId).toBe('backlog')
  await post(path,x)
  expect((await read()).tickets[0]).toMatchObject({columnId:dev.id,assigneeId:user.id})
  const y=await move(dev.id,qa,qa.handoff)
  await post(path,{...y,handoff:undefined},409)
  await post(path,{...y,handoff:{kind:'bot',id:bot.id,revision:1}},409)
  expect((await read()).assignments).toHaveLength(0)
  expect((await read()).tickets[0].columnId).toBe(dev.id)
  await post(path,y)
  await server.restart()
  await post(path,y)
  const b=await read()
  expect(b.assignments).toHaveLength(1)
  expect(b.assignments[0].workflow.id).toBe(workflow.id)
  expect(b.tickets[0].status).toBe('queued')
  const other = await owner.request('projects',{name:'独立'})
  await owner.project(other,'columns',{revision:0,columns:[...defaults,qa],operationId:'no-cross'},404)
})

test('unavailable or changed agents never receive work from a stale column drop', async () => {
  await using server = workspace()
  const { owner, post, defaults, read } = await fixture(server)
  const { code }=await post('pair',{})
  const { deviceId }=await owner.request('client/register',{code,workspace:'qa',name:'测试机',harness:'ACP'})
  const bot=await post('bots',{name:'协助',instructions:'校对',deviceId})
  const lane={...column('提交校对'),handoff:{kind:'bot',id:bot.id,revision:bot.revision}}
  await post('columns',{operationId:'config',revision:0,columns:[...defaults,lane]})
  const t=await post('tickets',ticket('校对请求'))
  const {ticketOrder}=await read()
  const data={operationId:'drop',version:t.version,side:'after',anchorId:null,columnId:lane.id,
    sourceRevision:ticketOrder.backlog.revision,revision:ticketOrder[lane.id].revision,handoff:lane.handoff}
  await post('bots',{id:bot.id,revision:bot.revision,name:'更新',instructions:'新要求',deviceId})
  await post('tickets/'+t.id+'/order',data,409)
  const b=await read()
  expect(b.tickets[0]).toMatchObject({columnId:'backlog',version:t.version})
  expect(b.assignments).toHaveLength(0)
})
