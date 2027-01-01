import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, distinct, field, id, list, requireRole } from './data.js'

export function enabledFields(store,p) {
  const fields = store.all(p,'ticketField')
  if (p===WORKSPACE_SCOPE || !p) return fields
  const enabled = store.all(p,'ticketCatalog')[0]?.fields ?? []
  return fields.concat(store.all(WORKSPACE_SCOPE,'ticketField').filter(f=>enabled.includes(f.id)))
}

export function defineField(store, scope, body) {
  const { permissions, projectId:p, user } = scope
  requireRole(permissions, 'manage')
  return store.once(p, user.id, 'ticket-fields', body, () => {
    const fields = enabledFields(store,p)
    const prev = body.id ? store.get(p, 'ticketField', body.id) : null
    if (prev) current(prev.revision, body.revision)
    else check(fields.length < 16, '每个项目最多设置 16 个工单属性。')
    const name = field(body.name, '属性名', 32)
    check(!fields.some(f=>f.name===name && f.id!==prev?.id), '属性名重复。', 409)
    if (p===WORKSPACE_SCOPE && prev) check(name===prev.name,'共享属性名称不可更改，可追加选项。')
    const type = prev?.type ?? body.type
    check(type === 'text' || type === 'select', '请选择文本或单选。')
    const options = type === 'text' ? [] :
      distinct(list(body.options, '选项', 32).map(o=>field(o, '选项', 40)), '选项')
    if (type === 'select') {
      check(options.length, '请添加选项。')
      check(!prev || prev.options.every(o=>options.includes(o)), '已有选项需保留，可追加新选项。')
    }
    return store.put(p, 'ticketField', { id:prev?.id ?? 'attr-'+id(), name, type, options, ...(p===WORKSPACE_SCOPE && {shared:true}), revision:(prev?.revision ?? 0)+1 })
  })
}

export function ticketFields(store, p, input) {
  check(input && typeof input==='object' && !Array.isArray(input), '工单属性无效。')
  const values = {}
  const keys = Object.keys(input)
  check(keys.length <= 16, '工单属性过多。')
  const fields = keys.length && enabledFields(store,p)
  for (const key of keys.sort()) {
    const spec = fields.find(f=>f.id===key)
    check(spec,'当前范围找不到该属性。',404)
    const value = field(input[key], spec.name, 160, true)
    if (!value) continue
    check(spec.type==='text' || spec.options.includes(value), '请从「'+spec.name+'」选择有效选项。')
    values[key] = value
  }
  return values
}
