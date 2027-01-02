import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'
import { selectedContext } from './workspace-context.js'

function readContext(params) {
  for (const key of ['project', 'scope', 'view', 'library', 'hub', 'agent']) {
    check(params.getAll(key).length <= 1, '读取参数不能重复。')
  }
  return selectedContext(params)
}

// Keep the internal workspace partition and listener configuration out of domain snapshots.
function boardResponse(state, view, teamRequest, teamUrl) {
  if (teamRequest && state.setup) return Response.json({ setup: false, localSetupRequired: true, user: null })
  if (view === 'session') return Response.json({ setup: state.setup, user: state.user })
  const includeAddress = state.user?.admin && view === null
  return Response.json({
    ...state,
    ...(state.projectId === WORKSPACE_SCOPE && { projectId: null, scope: 'workspace' }),
    teamUrl: includeAddress ? teamUrl ?? null : undefined,
  })
}

export function httpReads({ modelProfiles, pluginClients, snapshot, locate, download, subscribe, current, discoverPlugins, addresses, web, manager, cli }) {
  return async function get(req, server, { path, params, teamRequest }) {
    if (path === '/api/board') {
      const view = params.get('view')
      const state = snapshot(req, readContext(params), {
        view, directory: params.get('library') === '1',
        hub: params.get('hub'), agent: params.get('agent'),
      })
      return boardResponse(state, view, teamRequest, addresses.teamUrl)
    }
    if (path === '/api/model-profiles') {
      check(!params.size,'模型配置仅在工作空间管理。')
      return Response.json(modelProfiles(current(req)),{headers:{'cache-control':'no-store'}})
    }
    if (path === '/api/plugins/clients') {
      check(params.size === 1 && params.has('pluginId'),'请仅选择工作空间插件。')
      return Response.json(pluginClients(current(req),params.get('pluginId')))
    }
    if (path === '/api/plugins/npm') {
      const result = await discoverPlugins(current(req),params)
      return Response.json(result)
    }
    if (path === '/api/events') {
      const project = readContext(params)
      const view = params.get('view')
      check(view === null || view === 'changes', '未知的订阅方式。')
      const response = subscribe(req, project, { live:view === null })
      server.timeout(req, 0)
      return response
    }
    const location = /^\/api\/tickets\/([^/]+)\/location$/.exec(path)
    if (location) return Response.json(locate(req, location[1]))
    const artifact = /^\/api\/projects\/([^/]+)\/tickets\/([^/]+)\/artifacts\/([^/]+)$/.exec(path)
    if (artifact && artifact[1] !== WORKSPACE_SCOPE) return download(req, ...artifact.slice(1))
    const sharedFile = /^\/api\/workspace\/tickets\/([^/]+)\/artifacts\/([^/]+)$/.exec(path)
    if (sharedFile) return download(req, WORKSPACE_SCOPE, ...sharedFile.slice(1))
    if (path === '/api/download/cli' || path === '/api/download/manage') {
      const user = current(req)
      check(user, '请先登录。', 401)
      check(!user.guest, '访客不能下载管理工具。', 403)
      const manage = path === '/api/download/manage'
      const binary = manage ? manager : cli
      check(existsSync(binary), '尚未构建本机客户端。', 404)
      return new Response(Bun.file(binary), { headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': manage ? 'attachment; filename="dubhive-manage"' : 'attachment; filename="dubhive"',
      } })
    }
    const name = path === '/' ? 'index.html' : path.slice(1)
    check(/^[a-z0-9_-]+\.(html|js|css|svg|woff2|png|webp|ico)$/i.test(name), '资源不存在。', 404)
    const file = Bun.file(join(web, name))
    check(await file.exists(), '资源不存在。', 404)
    return new Response(file)
  }
}
