import { check, field, requireRole } from './data.js'

// Run all edits within the same immediate transaction as a single-ticket write.
// Reuse its role, revision, workflow, activity, idempotency and triage checks.
export function tableEdit(req, body, access, work, store, event) {
  const { rows, key, value } = body
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= 100, '每次可以更新 1 至 100 张工单。')
  check(['priority','startDate','dueDate','labels','assigneeId','goalId'].includes(key) &&
    Object.hasOwn(body, 'value'), '不支持修改此字段。')
  const op = field(body.operationId, '操作编号', 100)
  const scopes = new Map()
  const seen = new Set()
  for (const row of rows) {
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
    for (const { id, projectId, version } of rows) {
      work.command(scopes.get(projectId), 'tickets/' + id + '/edit', {
        version, [key]: value, operationId: op + ':' + id,
      })
    }
    event.projects = [...scopes.keys()]
    return { count: rows.length }
  })
}
