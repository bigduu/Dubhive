import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, distinct, field, id as newId, list, requireRole } from './data.js'

// Run all edits within the same immediate transaction as a single-ticket write.
// Reuse its role, revision, workflow, activity, idempotency and triage checks.
export function tableEdit(req, body, access, work, store, event) {
  const { rows, key, value } = body
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= 100, '每次可以更新 1 至 100 张工单。')
  check(['priority','startDate','dueDate','labels','assigneeId','goalId'].includes(key) &&
    Object.hasOwn(body, 'value'), '不支持修改此字段。')
  const mode = body.labelMode ?? 'replace'
  check(mode==='replace' || (key==='labels' && ['add','remove'].includes(mode)), '请选择有效的标签操作。')
  const changes = mode!=='replace' && distinct(list(value,'标签',12).map(item=>field(item,'标签',24)),'标签')
  if (changes) check(changes.length,'请至少选择一个标签。')
  const op = field(body.operationId, '操作编号', 100)
  const scopes = new Map()
  const seen = new Set()
  for (const row of rows) {
    if (row?.projectId === null) row.projectId = WORKSPACE_SCOPE
    else check(row?.projectId !== WORKSPACE_SCOPE, '工单上下文无效。')
    check(row && typeof row.id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(row.id) &&
      typeof row.projectId === 'string' && row.projectId && Number.isSafeInteger(row.version) && row.version > 0, '工单或版本无效。')
    const { id, projectId } = row
    check(!seen.has(id), '请勿重复选择同一张工单。')
    seen.add(id)
    if (!scopes.has(projectId)) {
      const scope = access.snapshot(req, projectId)
      check(scope.user, '请先登录。', 401)
      check(scope.projectId === projectId, '未找到项目。', 404)
      requireRole(scope.permissions, 'dispatch')
      scopes.set(projectId, scope)
    }
  }
  // Check every live grant before replay. The account-level receipt binds the
  // complete selection and stores only a count, even when the first row changes.
  const actor = scopes.get(rows[0].projectId).user.id
  return store.once('', actor, 'tickets/edit', body, () => {
    const restore = []
    for (const { id, projectId, version } of rows) {
      const ticket = store.get(projectId,'ticket',id)
      let next=value
      if (changes) {
        const previous=ticket.labels ?? []
        next = mode==='add' ? [...new Set([...previous,...changes])] : previous.filter(v=>!changes.includes(v))
      }
      const updated = work.command(scopes.get(projectId), 'tickets/' + id + '/edit', {
        version, [key]: next, operationId: newId(),
      })
      if (updated.version !== version) restore.push({ id, projectId, version:updated.version,
        value:ticket[key] ?? (key==='labels' ? [] : key==='priority' ? 'none' : null) })
    }
    if (restore.length) store.put('', 'tableUndo', { id:actor, key, op, rows:restore })
    event.projects = [...scopes.keys()]
    return { count: rows.length, ...(body.offerUndo && restore.length && { undo:op, changed:restore.length }) }
  })
}

// The browser holds a reference only. Values and exact post-edit versions come
// from the actor's last successful edit. No partial restore on stale grants,
// a later edit, or an assignment change. Uses the outer immediate transaction.
export function tableUndo(req, body, access, work, store, event) {
  const actor = access.current(req)?.id
  check(actor, '请先登录。', 401)
  const saved = store.get('', 'tableUndo', actor)
  check(saved.op === body.undo, '已有其他批量操作，无法撤销。', 409)
  const scopes = new Map()
  for (const { projectId } of saved.rows) {
    if (scopes.has(projectId)) continue
    const scope = access.snapshot(req, projectId)
    check(scope.projectId===projectId, '未找到项目。', 404)
    requireRole(scope.permissions, 'dispatch')
    scopes.set(projectId, scope)
  }
  return store.once('', actor, 'tickets/undo', body, () => {
    for (const { id, projectId, version, value } of saved.rows) {
      work.command(scopes.get(projectId), 'tickets/'+id+'/edit', {
        version, [saved.key]:value, operationId: newId(),
      })
    }
    event.projects = [...scopes.keys()]
    return { count: saved.rows.length }
  })
}
