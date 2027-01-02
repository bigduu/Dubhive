import { subscriptionStore } from './storage/notification.js'
import { check } from './data.js'

// Only an explicit read advances this user's cursor. A missing row means unopened,
// including tickets created before this feature and tickets authored by the user.
export function personalFlags(version, row) {
  return { subscribed: !!row.subscribed, unread: (row.readVersion ?? 0) < version }
}

export function createSubscriptions(db, store, access) {
  const subscriptions = subscriptionStore(db)

  return function subscription(user, projectId, ticketId, action, input) {
    check(user, '请先登录。', 401)
    check(access.allowed(user.id, projectId, 'view'), '未找到项目', 404)
    const { version } = store.get(projectId, 'ticket', ticketId)
    if (action === 'pin') {
      check(!user.guest, '访客只能查看项目内容。', 403)
      check(typeof input.pinned === 'boolean' && Object.keys(input).every(k => k === 'pinned' || k === 'operationId'),
        '请选择是否固定工单。')
      subscriptions.setPinned(user.id, ticketId, input.pinned)
      return { pinned: input.pinned }
    }
    const key = [user.id, projectId, ticketId]
    const row = subscriptions.flags(...key)
    const field = action === 'follow' ? 'subscribed' : 'version'
    check(Object.keys(input).every(k => k === field || k === 'operationId' ||
      (action === 'read' && k === 'noticeCursor')), '请只提交当前工单的个人状态。')
    if (action === 'follow') {
      check(typeof input.subscribed === 'boolean', '请选择是否订阅。')
      if (row.subscribed === Number(input.subscribed)) return personalFlags(version, row)
      row.subscribed = Number(input.subscribed)
    } else {
      check(Number.isSafeInteger(input.version) && input.version > 0, '请提供已读的工单版本。')
      check(input.version <= version, '工单版本无效，请刷新后重试。', 409)
      if (input.noticeCursor != null) {
        check(Number.isSafeInteger(input.noticeCursor) && input.noticeCursor > 0, '通知游标无效。')
        subscriptions.readThrough(...key, input.noticeCursor, new Date().toISOString())
      }
      if (input.version <= row.readVersion) return personalFlags(version, row)
      row.readVersion = input.version
    }
    subscriptions.save(...key, row)
    return personalFlags(version, row)
  }
}
