import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'

// The storage partition must never be usable as a project identifier. In
// particular /workspace must not inherit project configuration endpoints.
export function selectedContext(params) {
  const p = params.get('project')
  check(p !== WORKSPACE_SCOPE, '未找到项目。', 404)
  if (!params.has('scope')) return p
  check(params.get('scope') === 'workspace' && p === null, '请选择一个有效的上下文。')
  return WORKSPACE_SCOPE
}

// Only these project commands also have a workspace form. Domain handlers
// still check permissions and resource ownership inside the write transaction.
const workspaceRoutes = [
  /^(?:ticket-catalog|ticket-fields)$/,
  /^collaboration\/(?:assign|squads)$/,
  /^automations(?:\/[^/]+\/(?:pause|resume|cancel|rotate|edit|run))?$/,
  /^chats\/.+$/,
  /^workflows(?:\/(?:templates|default))?$/,
  /^tickets(?:\/triage-settings)?$/,
  /^tickets\/[^/]+\/(?:follow|read|pin|order|artifacts|review|edit|comment|submit|triage|dispatch|continue|cancel|stop|interrupt|resolve|routing|children|duplicate)$/,
]

export function commandContext(path) {
  const project = /^\/api\/projects\/([^/]+)\/(.+)$/.exec(path)
  if (project && project[1] !== WORKSPACE_SCOPE) return project.slice(1)
  const route = path.match(/^\/api\/workspace\/(.+)$/)?.[1]
  check(route && workspaceRoutes.some(pattern => pattern.test(route)), '操作不存在。', 404)
  return [WORKSPACE_SCOPE, route]
}
