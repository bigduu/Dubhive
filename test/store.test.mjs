import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.mjs'

function file(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dubhive-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'board.sqlite')
}

function seed(store) {
  const goal = store.createGoal({ operationId: 'goal', title: '上线帮助中心' })
  const ticket = store.createTicket({
    operationId: 'ticket', goalId: goal.id, title: '示例', description: '新增说明', acceptance: '给出完整命令',
  })
  const dispatch = { operationId: 'dispatch', ticketId: ticket.id, version: ticket.version, hostId: 'demo' }
  return { goal, ticket, dispatch }
}

const result = { revision: 'rev1', summary: '已更新示例', checks: ['检查示例'], terminated: true }

test('restarts preserve the request and original receipts without duplicating events', t => {
  const path = file(t)
  let store = openStore(path)
  t.after(() => store.close())
  const { goal, ticket, dispatch } = seed(store)
  const queued = store.dispatch(dispatch)
  const expected = {
    principal: 'local', assignmentId: queued.id, generation: 1, goal: goal.title,
    title: ticket.title, description: ticket.description, acceptance: ticket.acceptance,
    inputRevision: '1', feedback: '',
  }
  assert.deepEqual(store.pending(), [{ ...queued, request: expected }])
  store.pending()[0].request.title = '本地改动'
  const binding = { assignmentId: queued.id, executionId: 'execution' }
  const running = store.start(binding)
  store.close()
  store = openStore(path)
  assert.deepEqual(store.pending(), [{ ...running, request: expected }])
  const submitted = store.submit({ ...binding, result })
  const state = store.board()
  store.close()
  store = openStore(path)
  assert.deepEqual(store.createGoal({ title: goal.title, operationId: 'goal' }), goal)
  assert.deepEqual(store.createTicket({ ...ticket, operationId: 'ticket' }), ticket)
  assert.deepEqual(store.dispatch(dispatch), queued)
  assert.deepEqual(store.start(binding), running)
  assert.deepEqual(store.submit({ result, ...binding }), submitted)
  assert.deepEqual(store.board(), state)
  assert.deepEqual(store.pending(), [])
  assert.equal(state.tickets[0].status, 'review')
  assert.deepEqual(state.events.map(e => e.version), [null, 1, 2, 3, 4])
  assert.ok(state.events.every(e => new Date(e.createdAt).toISOString() === e.createdAt))
})

test('two connections cannot dispatch or review the same version twice', t => {
  const path = file(t)
  const a = openStore(path)
  const b = openStore(path)
  t.after(() => { a.close(); b.close() })
  const { ticket, dispatch } = seed(a)
  const queued = a.dispatch(dispatch)
  assert.deepEqual(b.dispatch(dispatch), queued)
  assert.throws(() => b.dispatch({ ...dispatch, operationId: 'racing' }), { status: 409 })
  assert.throws(() => b.dispatch({ ...dispatch, version: 2 }), { status: 409 })
  assert.throws(() => b.createGoal({ operationId: 'dispatch', title: '新目标' }), { status: 409 })
  const binding = { assignmentId: queued.id, executionId: 'execution' }
  a.start(binding)
  a.submit({ ...binding, result })
  const review = { operationId: 'review', ticketId: ticket.id, version: 4, decision: 'accept' }
  const accepted = b.review(review)
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.version, 5)
  assert.deepEqual(a.review(review), accepted)
  const rework = { ...review, decision: 'rework', note: '重做' }
  assert.throws(() => a.review(rework), { status: 409 })
  assert.throws(() => a.review({ ...rework, operationId: 'racing' }), { status: 409 })
  assert.throws(() => a.dispatch({ ...dispatch, operationId: 'racing', version: 5 }), { status: 409 })
  assert.equal(a.board().events.length, 6)
  assert.equal(b.board().assignments.length, 1)
})

test('only the current terminated execution is reviewable and rework retains its evidence', t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const { ticket, dispatch } = seed(store)
  const first = store.dispatch(dispatch)
  const binding = { assignmentId: first.id, executionId: 'exec-1' }
  assert.throws(() => store.submit({ ...binding, result }), { status: 409 })
  store.start(binding)
  const running = store.board()
  assert.throws(() => store.start({ ...binding, executionId: 'exec-2' }), { status: 409 })
  assert.throws(() => store.submit({ ...binding, result, executionId: 'other' }), { status: 409 })
  assert.throws(() => store.submit({ ...binding, result: { ...result, terminated: false } }), { status: 409 })
  assert.throws(() => store.submit({ ...binding, result: { ...result, checks: [false] } }), { status: 400 })
  assert.deepEqual(store.board(), running)
  store.submit({ ...binding, result })
  assert.throws(() => store.submit({ ...binding, result: { ...result, revision: 'rev2' } }), { status: 409 })
  const review = { ticketId: ticket.id, operationId: 'rework', decision: 'rework', version: 4 }
  assert.throws(() => store.review({ ...review, note: '   ' }), { status: 400 })
  const note = '请补充安装命令'
  const backlog = store.review({ ...review, note })
  assert.equal(backlog.status, 'backlog')
  assert.equal(backlog.version, 5)
  assert.deepEqual(store.pending(), [])
  const second = store.dispatch({ ...dispatch, operationId: 'again', version: 5 })
  assert.notEqual(second.id, first.id)
  assert.equal(second.generation, 2)
  assert.equal(store.pending()[0].request.feedback, note)
  assert.equal(store.pending()[0].request.inputRevision, '5')
  assert.throws(() => store.start({ ...binding, assignmentId: second.id }), { status: 409 })
  const next = { assignmentId: second.id, executionId: 'exec-2' }
  store.start(next)
  assert.throws(() => store.start(binding), { status: 409 })
  assert.throws(() => store.submit({ ...binding, result }), { status: 409 })
  store.submit({ ...next, result: { ...result, revision: 'rev2' } })
  const accept = { ticketId: ticket.id, operationId: 'accept', decision: 'accept' }
  assert.throws(() => store.review({ ...accept, version: 4 }), { status: 409 })
  assert.equal(store.review({ ...accept, version: 8 }).version, 9)
  const [old, current] = store.board().assignments
  assert.equal(old.status, 'rework')
  assert.deepEqual(old.result, result)
  assert.deepEqual(old.review, { decision: 'rework', note })
  assert.equal(current.status, 'accepted')
  assert.equal(current.result.revision, 'rev2')
  assert.deepEqual(current.review, { decision: 'accept', note: '' })
})

test('invalid input and missing records leave no partial writes or spent operation IDs', t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const { goal, dispatch } = seed(store)
  const before = store.board()
  for (const title of [false, '', 'a'.repeat(161), '\0']) {
    assert.throws(() => store.createGoal({ operationId: 'extra', title }), { status: 400 })
  }
  const ticket = { operationId: 'extra', goalId: goal.id, title: '新增', acceptance: '内容齐备' }
  for (const invalid of [{ description: 'a'.repeat(4001) }, { acceptance: ' ' }, { acceptance: 'a'.repeat(2001) }]) {
    assert.throws(() => store.createTicket({ ...ticket, ...invalid }), { status: 400 })
  }
  assert.throws(() => store.createTicket({ ...ticket, goalId: 'missing' }), { status: 404 })
  assert.throws(() => store.dispatch({ ...dispatch, hostId: 'other' }), { status: 400 })
  assert.throws(() => store.dispatch({ ...dispatch, version: '1' }), { status: 400 })
  assert.throws(() => store.dispatch({ ...dispatch, ticketId: 'missing' }), { status: 404 })
  assert.throws(() => store.start({ assignmentId: 'missing', executionId: 'e' }), { status: 404 })
  assert.deepEqual(store.board(), before)
  assert.equal(store.createTicket(ticket).description, '')
})
