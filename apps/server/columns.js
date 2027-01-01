import { check, current, distinct, field, list, now, requireRole } from './data.js'
import { binding } from './column-handoff.js'

// A manual column is a planning bucket. Only the existing work commands can
// put a ticket into one of the execution or review states.
const standard = [
  ['planning', '待规划', 'backlog'], ['backlog', '待办', 'backlog'], ['queued', '待执行', 'queued'],
  ['running', '进行中', 'running'], ['review', '待验收', 'review'], ['blocked', '已阻塞', 'backlog'],
  ['accepted', '已验收', 'accepted'],
].map(([id, name, stage]) => ({ id, name, stage, hidden: false, builtin: true }))

export function manualColumn(columns, value) {
  if (value === undefined) {
    const visible = columns.filter(c => c.stage === 'backlog' && !c.hidden)
    return visible.find(c=>c.initial)?.id ?? visible.find(c => c.id === 'backlog')?.id ?? visible[0]?.id ?? 'backlog'
  }
  const target = columns.find(c => c.id === value)
  check(target?.stage === 'backlog' && !target.hidden, '请选择当前项目中的手动列。', 409)
  return target.id
}

export function createColumns(store, access) {
  function snapshot(project) {
    const saved = project && store.all(project, 'board-layout')[0]
    return { boardColumns: saved?.columns ?? standard, columnRevision: saved?.revision ?? 0 }
  }
  function save(scope, data, catalog = false) {
    const { permissions, projectId: p, user } = scope
    requireRole(permissions, 'manage')
    return store.once(p, user.id, 'columns', data, () => {
      const { boardColumns, columnRevision } = snapshot(p)
      current(columnRevision, data.revision)
      const columns = list(data.columns, '看板列', 24).map(item => {
        const id = field(item?.id, '列编号', 64)
        const name = field(item.name, '列名', 24).normalize('NFC')
        const base = standard.find(c => c.id === id)
        check(base || /^custom-[a-f0-9-]{36}$/.test(id), '列编号无效。')
        check(!/[\p{Cc}\p{Cs}]/u.test(name) && typeof item.hidden === 'boolean', '列设置无效。')
        check(item.stage === (base?.stage ?? 'backlog'), '系统状态不可替换。')
        const column = { id, name, stage: base?.stage ?? 'backlog', hidden: item.hidden, builtin: !!base }
        const previous = boardColumns.find(c=>c.id===id)
        if (catalog ? item.shared : previous?.shared) {
          check(!previous || previous.name===name,'共享状态请在空间目录内维护。',409)
          column.shared=true
        }
        if (item.handoff != null) {
          check(!base, '只能为自定义列配置交接。')
          column.handoff = binding(scope, store, access, item.handoff)
        }
        return column
      })
      distinct(columns, '列编号', item => item.id)
      distinct(columns, '列名', item => item.name.toLowerCase())
      const ids = new Set(columns.map(c => c.id))
      check(standard.every(c => ids.has(c.id)), '系统列只能隐藏，不能删除。')
      if (!catalog) check(boardColumns.every(c=>!c.shared || ids.has(c.id)),'请在工单目录中停用共享状态。',409)
      const initial = catalog ? data.initial : boardColumns.find(c=>c.initial)?.id
      if (initial) {
        const target = columns.find(c=>c.id===initial && c.stage==='backlog' && !c.hidden)
        check(target || !catalog,'默认状态必须是已启用的手动列。')
        if (target) target.initial=true
      }
      check(columns.some(c => !c.hidden), '请至少显示一列。')
      const removed = new Set(boardColumns.filter(c => !ids.has(c.id)).map(c => c.id))
      let moved = 0
      if (removed.size) {
        const columnId = manualColumn(columns)
        for (const ticket of store.all(p, 'ticket')) {
          if (!removed.has(ticket.columnId)) continue
          // A ticket might have left planning. Clearing the obsolete bucket
          // then must not invalidate an in-flight delivery or a review.
          if (ticket.status === 'backlog') {
            ticket.version++
            ticket.updatedAt = now()
            moved++
          }
          store.put(p, 'ticket', { ...ticket, columnId })
        }
      }
      store.put(p, 'board-layout', { id: 'layout', columns, revision: columnRevision + 1 })
      return { revision: columnRevision + 1, moved }
    })
  }
  return { snapshot, save }
}
