import { expect, test } from 'bun:test'
import { schedule } from '../apps/web/timeline.js'

test('projects without dates stay unscheduled', () => {
  const project = { id: 'p' }
  const plan = schedule([project], { p: {} }, Date.UTC(2027, 0, 1))
  expect(plan.scheduled).toEqual([])
  expect(plan.unscheduled).toEqual([project])
})
