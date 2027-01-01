import { check } from './data.js'

const sidebarOrder = ['properties','workflow','planning','relations','artifacts','execution','metadata']
function validateSidebar(value) {
  const valid = items => Array.isArray(items) && items.length === new Set(items).size && items.every(k => sidebarOrder.includes(k))
  check(value && Object.keys(value).length === 2 && valid(value.order) && value.order.length === sidebarOrder.length &&
    valid(value.hidden) && !value.hidden.includes('properties'), '请保留工单属性并检查侧边栏顺序。')
}

const defaults = {
  theme: 'dark', density: 'standard', ticketOpen: 'page',
  shortcuts: { search: 'Mod+K', compose: 'C', rail: 'Mod+B', panel: '/', preferences: 'Mod+,' },
}
const choices = {
  theme: ['dark', 'light', 'system'],
  density: ['compact', 'standard', 'comfortable'],
  ticketOpen: ['page', 'preview'],
}

function validate(shortcuts) {
  check(shortcuts && typeof shortcuts === 'object' && !Array.isArray(shortcuts) &&
    Object.keys(shortcuts).length === Object.keys(defaults.shortcuts).length, '请提供完整的快捷键设置。')
  const used = new Set()
  for (const key of Object.keys(defaults.shortcuts)) {
    const value = shortcuts[key]
    if (value === '') continue
    check(typeof value === 'string' && /^(Mod\+)?(Shift\+)?[A-Z0-9/,]$/.test(value) &&
      !['J','K','Mod+C','Mod+V','Mod+X','Mod+A','Mod+Z','Mod+R','Mod+T','Mod+W','Mod+N','Mod+L','Mod+Q'].includes(value),
      '请选择其他组合，避免与系统或列表操作冲突。')
    check(!used.has(value), '这个快捷键已被其他操作使用。')
    used.add(value)
  }
}

export function personalPreferences(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_preferences (
    userId TEXT PRIMARY KEY REFERENCES access_users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, settings TEXT NOT NULL
  )`)
  const get = db.query('SELECT revision, settings FROM personal_preferences WHERE userId=?')
  const write = db.query(`INSERT INTO personal_preferences VALUES (?,?,?)
    ON CONFLICT(userId) DO UPDATE SET revision=excluded.revision, settings=excluded.settings`)
  function read(id) {
    const row = get.get(id)
    return { ...(row ? JSON.parse(row.settings) : defaults), revision: row?.revision ?? 0, defaultKeys: defaults.shortcuts, sidebarOrder }
  }
  function save(user, data) {
    check(user, '请先登录。', 401)
    check(data.userId === user.id, '当前账号已更换，请刷新页面。', 403)
    const { revision, defaultKeys, sidebarOrder, ...settings } = read(user.id)
    check(data.revision === revision, '个人设置已更新，请重新选择。', 409)
    const { key, value } = data
    if (key === 'shortcuts') validate(value)
    else if (key === 'ticketSidebar') validateSidebar(value)
    else check(Object.hasOwn(choices, key) && choices[key].includes(value), '不支持这项偏好设置。')
    settings[key] = value
    write.run(user.id, revision + 1, JSON.stringify(settings))
    return read(user.id)
  }
  return { read, save }
}
