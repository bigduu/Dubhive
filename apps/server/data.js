import { randomUUID, randomBytes, createHash } from 'node:crypto'

export const id = randomUUID
export const now = () => new Date().toISOString()
export const secret = () => randomBytes(32).toString('base64url')
export const digest = input => createHash('sha256').update(input).digest('hex')

export function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

export function field(value, label, limit = 120, optional = false) {
  if (optional && value == null) return ''
  check(typeof value === 'string' && !value.includes('\0') && value.isWellFormed(), label + '格式无效')
  const text = value.trim()
  check((optional || text) && [...text].length <= limit, label + '需填写且最多 ' + limit + ' 个字符')
  return text
}

export function list(input, label, max = 64) {
  check(Array.isArray(input) && input.length <= max, label + '列表无效或过长')
  return input
}

export function distinct(input, label, key = v => v) {
  check(new Set(input.map(key)).size === input.length, label + '不能重复')
  return input
}

export function current(actual, expected) {
  check(actual === expected, '内容已变化，请刷新后核对当前版本。', 409)
}

export function requireRole(permissions, role) {
  check(permissions.includes(role), '缺少此项目的操作权限。', 403)
}

export const priorities = ['urgent', 'high', 'medium', 'low', 'none']

export function date(value) {
  if (value === null) return null
  const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
  check(valid, '请输入有效的日期，格式为 YYYY-MM-DD。')
  return value
}
