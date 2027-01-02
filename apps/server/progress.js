import { maxEvents, maxPreview, toolKinds, toolStatuses } from '../../packages/acp/progress.js'
import { check, list, now } from './data.js'

const fields = new Set(['id', 'generation', 'claimId', 'sessionId', 'seq', 'preview', 'events'])

function publicEvent(event) {
  const { type, at, name, status } = event ?? {}
  check(typeof at === 'string' && at.length === 24 && Number.isFinite(Date.parse(at)) &&
    new Date(at).toISOString() === at, '活动时间无效。')
  if (type === 'message' && Object.keys(event).length === 2) return { type, at }
  check(type === 'tool' && Object.keys(event).length === 4 &&
    toolKinds.has(name) && toolStatuses.has(status), '活动内容无效。')
  return { type, name, status, at }
}

export function progressSnapshot(previous, data) {
  const { seq, preview } = data
  check(Object.keys(data).every(key => fields.has(key)), '活动字段无效。')
  check(Number.isSafeInteger(seq) && seq > 0, '活动序号无效。')
  check(typeof preview === 'string' && preview.length <= maxPreview * 2 && preview.isWellFormed() &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(preview) && [...preview].length <= maxPreview, '活动预览无效。')
  const events = list(data.events, '活动记录', maxEvents).map(publicEvent)
  check(events.length > 0, '缺少活动记录。')
  if (previous) {
    if (previous.seq === seq && previous.preview === preview &&
        JSON.stringify(previous.events) === JSON.stringify(events)) return previous
    check(seq > previous.seq, '此活动序号已使用。', 409)
    const elapsed = Date.now() - Date.parse(previous.updatedAt)
    check(elapsed < 0 || elapsed >= 100, '活动更新过于频繁。', 429)
  }
  return { seq, updatedAt: now(), preview, events }
}
