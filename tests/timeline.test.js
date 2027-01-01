import { expect, test } from 'bun:test'
import { schedule } from '../apps/web/timeline.js'

test('projects without dates stay unscheduled', () => {
  const project = { id: 'p' }
  const plan = schedule([project], { p: {} }, Date.UTC(2027, 0, 1))
  expect(plan.scheduled).toEqual([])
  expect(plan.unscheduled).toEqual([project])
})

test('cross-year ranges include both years for matching months and days', () => {
  const project = { id: 'p' }
  const plan = schedule([project], { p: { startDate: '2027-01-01', targetDate: '2028-01-01' } }, Date.UTC(2027, 0, 1))
  expect(plan.scheduled[0].range).toBe('2027/01/01 – 2028/01/01')
})

test('cross-year ranges include both years across New Year’s Eve', () => {
  const project = { id: 'p' }
  const plan = schedule([project], { p: { startDate: '2026-12-31', targetDate: '2027-01-01' } }, Date.UTC(2027, 0, 1))
  expect(plan.scheduled[0].range).toBe('2026/12/31 – 2027/01/01')
})
