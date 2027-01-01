import { expect, test } from 'bun:test'
import { deadline } from '../apps/web/deadline.js'

test('a ticket without a deadline has no chip, accepted tickets retain the literal date', () => {
  expect(deadline(null, 'backlog')).toBeNull()
  expect(deadline(undefined, 'review')).toBeNull()
  expect(deadline('2026-12-31', 'accepted', new Date(2027, 0, 2))).toEqual({ label: '2026-12-31', tone: 'normal' })
})

test('the current local day stays due today from midnight through its final minute', () => {
  for (const hour of [0, 9, 23]) {
    expect(deadline('2027-01-01', 'running', new Date(2027, 0, 1, hour, 59)))
      .toEqual({ label: '今天到期', tone: 'soon' })
  }
})

test('tomorrow includes year boundaries but later dates remain absolute', () => {
  const today = new Date(2026, 11, 31, 23, 55)
  expect(deadline('2027-01-01', 'backlog', today)).toEqual({ label: '明天到期', tone: 'soon' })
  expect(deadline('2027-01-02', 'backlog', today)).toEqual({ label: '2027-01-02', tone: 'normal' })
})

test('overdue days include leap days and are independent of wall-clock hours', () => {
  expect(deadline('2024-02-28', 'review', new Date(2024, 2, 1, 0, 1)))
    .toEqual({ label: '已逾期 2 天', tone: 'late' })
  for (const [month, day] of [[2, 15], [10, 8]]) {
    const today = new Date(2027, month, day, 0, 5)
    const date = month === 2 ? '2027-03-14' : '2027-11-07'
    expect(deadline(date, 'unknown', today)).toEqual({ label: '已逾期 1 天', tone: 'late' })
  }
})

test('invalid dates never show a misleading relative chip', () => {
  for (const invalid of ['2027-02-29', 'bad', '2027-04-31', '2027-1-1']) {
    expect(deadline(invalid, 'backlog')).toBeNull()
  }
})
