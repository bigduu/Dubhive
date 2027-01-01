import { expect, test } from 'bun:test'
import { schedule } from '../apps/web/timeline.js'

const range = (startDate, targetDate) => schedule([{id:'p'}], {p:{startDate,targetDate}}, 0).scheduled[0]

test('same-year timeline stays compact and includes both endpoints', () => {
  const period = range('2027-03-01', '2027-03-02')
  expect(period.range).toBe('03/01 – 03/02')
  expect(period.end - period.start).toBe(86400000)
})

test('equal endpoints and projects with only one date have a single label', () => {
  expect(range('2027-03-01', '2027-03-01').range).toBe('03/01')
  expect(range(undefined, '2027-03-01').range).toBe('03/01')
  expect(range('2027-03-01', null).range).toBe('03/01')
})
