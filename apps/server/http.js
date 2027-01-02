import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'
import { selectedContext } from './workspace-context.js'
import { teamSignInGuard } from './team-endpoint.js'

const clientPath = /^\/api\/client\/(register|poll|start|progress|report|identity|publication)$/
const maxJson = 2 * 1024 * 1024
const login = new Set(['/api/login', '/api/invitations/accept', '/api/account/reset', '/api/account/password'])

function protectedResponse(response) {
  const h = response.headers
  h.set('Cache-Control', 'no-store')
  h.set('X-Content-Type-Options', 'nosniff')
  h.set('Referrer-Policy', 'no-referrer')
  h.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'")
  return response
}

// The listener determines the audience. A caller cannot switch to a different
// API surface with a URL, a forwarded header or a session cookie.
function requestTarget(req, server, surface, addresses) {
  const teamRequest = surface === 'team'
  const secure = teamRequest || surface === 'remote'
  const host = req.headers.get('host')
  const origin = (secure ? 'https://' : 'http://') + host
  const validHost = teamRequest ? origin === addresses.teamUrl : secure ? origin === addresses.remote.url :
    host === '127.0.0.1:' + server.port || host === 'localhost:' + server.port
  const url = new URL(req.url)
  const path = url.pathname
  const hook = req.method === 'POST' && /^\/api\/hooks\/([a-f0-9-]{36})$/.exec(path)
  const link = req.method === 'POST' && /^\/api\/links\/([a-f0-9-]{36})$/.exec(path)
  const action = clientPath.exec(path)?.[1]
  const requireOrigin = teamRequest && req.method === 'POST' && !hook && !link
  const landing = req.method === 'GET' && path === '/'
  check(validHost && (req.headers.get('origin') === origin || (!requireOrigin && !req.headers.has('origin')))
    && (landing || req.headers.get('sec-fetch-site') !== 'cross-site'), '服务地址与当前端口不匹配。', 403)
  if (teamRequest) {
    check(path !== '/api/setup', '请在服务器本机完成首次初始化。', 403)
    check(!action, '操作不存在。', 404)
  }
  if (surface === 'client' || surface === 'remote') check(req.method === 'POST' && action, '操作不存在。', 404)
  return { path, origin, url, hook, link, action, teamRequest }
}

export function httpListeners({ access, tickets, artifacts, board, events, links, automations,
  execute, member, client, addresses, web, manager, cli }) {
  const signIn = teamSignInGuard()
  async function get(req, server, { path, url, teamRequest }) {
    const location = /^\/api\/tickets\/([^/]+)\/location$/.exec(path)
    if (location) return Response.json(tickets.location(req,location[1]))
    const artifact = /^\/api\/projects\/([^/]+)\/tickets\/([^/]+)\/artifacts\/([^/]+)$/.exec(path)
    if (artifact && artifact[1] !== WORKSPACE_SCOPE) return artifacts.download(req, ...artifact.slice(1))
    const sharedFile = /^\/api\/workspace\/tickets\/([^/]+)\/artifacts\/([^/]+)$/.exec(path)
    if (sharedFile) return artifacts.download(req, WORKSPACE_SCOPE, ...sharedFile.slice(1))
    if (path === '/api/events') {
      const response = events.subscribe(req, selectedContext(url.searchParams))
      server.timeout(req, 0)
      return response
    }
    if (path === '/api/board') {
      const params = url.searchParams
      const snapshot = board.immediate(req, selectedContext(params), {
        directory: params.get('library') === '1', hub: params.get('hub'), agent: params.get('agent'),
      })
      if (snapshot.user?.admin) snapshot.teamUrl = addresses.teamUrl ?? null
      if (teamRequest && snapshot.setup) return Response.json({ setup: false, localSetupRequired: true, user: null })
      if (snapshot.projectId === WORKSPACE_SCOPE) Object.assign(snapshot, {projectId:null,scope:'workspace'})
      return Response.json(snapshot)
    }
    if (path === '/api/download/cli' || path === '/api/download/manage') {
      const manage=path==='/api/download/manage'
      const binary=manage?manager:cli
      const user = access.current(req)
      check(user, '请先登录。', 401)
      check(!user.guest,'访客不能下载管理工具。',403)
      check(existsSync(binary), '尚未构建本机客户端。', 404)
      return new Response(Bun.file(binary), { headers: { 'Content-Type': 'application/octet-stream',
        'Content-Disposition': manage?'attachment; filename="dubhive-manage"':'attachment; filename="dubhive"' } })
    }
    const name = path === '/' ? 'index.html' : path.slice(1)
    check(/^[a-z0-9_-]+\.(html|js|css|svg|woff2|png|webp|ico)$/i.test(name), '资源不存在。', 404)
    const file = Bun.file(join(web, name))
    check(await file.exists(), '资源不存在。', 404)
    return new Response(file)
  }

  async function post(req, server, { path, origin, teamRequest, hook, link, action }) {
    check(req.method === 'POST' && path.startsWith('/api/'), '请求方式不支持。', 405)
    check(/^application\/json(?:;|$)/i.test(req.headers.get('content-type') ?? ''), '请提交 JSON 数据。', 415)
    const body = await req.json().catch(() => null)
    check(body && typeof body === 'object' && !Array.isArray(body), '无效的 JSON 请求。')
    if (link) {
      const { project, result } = links.receive.immediate(link[1],req.headers.get('authorization'),body)
      if (project) events.notify(project,'connections')
      return Response.json(result)
    }
    if (hook) {
      const { project, result } = automations.receive.immediate(hook[1], req.headers.get('authorization'), body)
      events.notify(project, 'automations')
      return Response.json(result)
    }
    if (action) {
      const token = req.headers.get('authorization')
      return Response.json(execute(event => client(action, token, body, event)))
    }
    const authenticate = () => access.auth(req, path, body, addresses.teamUrl ?? origin)
    const handled = teamRequest && login.has(path)
      ? await signIn(server.requestIP(req)?.address, authenticate) : await authenticate()
    if (handled) {
      if (login.has(path) || ['/api/logout', '/api/account/revoke', '/api/teams'].includes(path) ||
          path.startsWith('/api/users/') || path.endsWith('/grants')) events.recheck()
      const edit = /^\/api\/projects\/([^/]+)\/profile-field$/.exec(path)
      if (edit) events.notify(edit[1], 'profile-field')
      return handled
    }
    return Response.json(execute(event => member(req, path, body, teamRequest ? addresses.local : origin, event)))
  }

  return (port, surface, secure) => Bun.serve({
    hostname: secure?.hostname ?? '127.0.0.1', tls: secure?.tls, port, development: false, maxRequestBodySize: maxJson,
    async fetch(req, server) {
      try {
        const target = requestTarget(req, server, surface, addresses)
        const handle = req.method === 'GET' ? get : post
        return protectedResponse(await handle(req, server, target))
      } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500
        if (status === 500) console.error('Dubhive request failed', error.name, error.code ?? '')
        return protectedResponse(Response.json({ error: status === 500 ? '操作未完成，请稍后重试。' : error.message }, { status }))
      }
    },
  })
}
