import { expect, test } from 'bun:test'
import { size } from '../apps/web/artifact-size.js'

test('attachment size in bytes and KiB', () => {
  expect(size(0)).toBe('0 B')
  expect(size(1023)).toBe('1023 B')
  expect(size(1024)).toBe('1.0 KiB')
  expect(size(1536)).toBe('1.5 KiB')
})

test('attachment size at the MiB boundary', () => {
  expect(size(1048576)).toBe('1.0 MiB')
})

test('attachment size in fractional MiB', () => {
  expect(size(1572864)).toBe('1.5 MiB')
})

test('attachment size rounds up to the MiB boundary', () => {
  expect(size(1048575)).toBe('1.0 MiB')
})
