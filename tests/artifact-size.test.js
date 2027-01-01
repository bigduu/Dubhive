import { expect, test } from 'bun:test'
import { size } from '../apps/web/artifact-size.js'

test('attachment size in bytes and KiB', () => {
  expect(size(0)).toBe('0 B')
  expect(size(1023)).toBe('1023 B')
  expect(size(1024)).toBe('1.0 KiB')
  expect(size(1536)).toBe('1.5 KiB')
})
