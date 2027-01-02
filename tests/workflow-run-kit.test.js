import { expect, test } from 'bun:test'
import { canContinue, canRework, hasRoute, passedFinalStep, nextTurn, receiptHandoff, transition } from '../apps/server/workflow-run.js'

const steps = [
  { name: '开发', mode: 'write', reviewRequired: true },
  { name: '审查', mode: 'read', onFailure: 0 },
  { name: 'QA', mode: 'test', onFailure: 0 },
]
const run = Object.freeze({ steps, index: 0, sequence: 0, reworks: 0, maxReworks: 1 })

test('human checkpoints recur on repair and terminal delivery waits for acceptance', () => {
  expect(transition({ workflow: run })).toEqual({ action: 'review', outcome: 'pass' })
  const review = transition({ workflow: run, decision: 'approve' })
  expect(review.action).toBe('advance')
  const qa = transition({ workflow: review.workflow, summary: 'OK\nDUBHIVE_REWORK' })
  expect(qa.workflow).toMatchObject({ index: 2, sequence: 2 })
  expect(transition({ workflow: qa.workflow })).toEqual({ action: 'complete', outcome: 'pass' })
  const repair = transition({ workflow: qa.workflow, git: { check: { exitCode: 1 } } })
  expect(repair.action).toBe('return')
  expect(repair.workflow).toMatchObject({ index: 0, sequence: 3, reworks: 1 })
  expect(transition({ workflow: repair.workflow }).action).toBe('review')
  const manual = transition({ workflow: repair.workflow, decision: 'return' })
  expect(manual.workflow).toMatchObject({ index: 0, sequence: 4, reworks: 1 })
})

test('a terminal step can still have a return branch, and only a passing receipt completes it', () => {
  const qa = { ...run, index: 2 }
  expect(hasRoute(qa)).toBe(true)
  expect(passedFinalStep({ workflow: qa, outcome: 'fail' })).toBe(false)
  expect(passedFinalStep({ workflow: run, outcome: 'pass' })).toBe(false)
  expect(passedFinalStep({ workflow: qa, outcome: 'pass' })).toBe(true)
  expect(passedFinalStep({ outcome: 'pass' })).toBe(false)
})

test('automatic returns share the CI budget and never invent a missing failure branch', () => {
  const fail = workflow => transition({ workflow, summary: 'DUBHIVE_REWORK\r\nfix' })
  expect(fail(run).action).toBe('stop')
  const first = { ...run, index: 1, sequence: 1 }
  const retry = fail(first)
  expect(retry.workflow).toEqual(nextTurn(first, 0, true))
  expect(canRework(retry.workflow)).toBe(false)
  const repeated = transition({ workflow: retry.workflow, decision: 'approve' })
  expect(fail(repeated.workflow)).toMatchObject({ action: 'stop', outcome: 'fail' })
})

test('native continuation requires the same receipt and unchanged acceptance criteria', () => {
  const ticket = { assignmentId: 'a', status: 'review', acceptance: 'all tests' }
  const latest = { id: 'a', status: 'review', summary: 'done', requirements: { acceptance: ticket.acceptance } }
  expect(canContinue(ticket, latest)).toBe(true)
  expect(canContinue({ ...ticket, status: 'backlog' }, { ...latest, status: 'rework' })).toBe(true)
  for (const override of [{ id: 'other' }, { pendingReview: true }, { authorityLost: true }, { status: 'running' }])
    expect(canContinue(ticket, { ...latest, ...override })).toBe(false)
  expect(canContinue({ ...ticket, acceptance: 'other' }, latest)).toBe(false)
})

test('handoff overlays the in-flight receipt and sends only new evidence to a returning author', () => {
  const rows = [{ id: 'first', step: 0 }, { id: 'author', step: 0 }, { id: 'qa', step: 2 }]
  const qa = { id: 'qa', workflow: { ...run, index: 2 }, summary: 'failed', git: { check: { exitCode: 1 } } }
  expect(JSON.parse(receiptHandoff(qa, rows, rows[1]))).toEqual([
    { step: 'QA', delivery: 'failed', check: { exitCode: 1 } },
  ])
  expect(rows[2]).toEqual({ id: 'qa', step: 2 })
  expect(() => receiptHandoff(qa, rows, { id: 'unrelated' })).toThrow()
  const self = { id: 'author', workflow: run, decision: 'return', summary: 'old', note: 'fix' }
  expect(JSON.parse(receiptHandoff(self, rows.slice(0, 2), self))).toEqual({ feedback: 'fix' })
})
