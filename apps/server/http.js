import { check } from './data.js'
import { httpReads } from './http-reads.js'
import { teamSignInGuard } from './team-endpoint.js'

const clientPath = /^\/api\/client\/(register|poll|start|progress|report|identity|publication|setup)$/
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
  return { path, origin, params: url.searchParams, hook, link, action, teamRequest }
}

export function httpListeners({ access, setup, plugins, configurePlugins, tickets, artifacts, board, events, links, automations,
  execute, member, client, addresses, web, manager, cli }) {
  const signIn = teamSignInGuard()
  const get = httpReads({
    modelProfiles:setup.models.view, pluginClients:setup.list, current: access.current, discoverPlugins:plugins.discover, locate: tickets.location, download: artifacts.download,
    snapshot: board, subscribe: events.subscribe, addresses, web, manager, cli,
  })

  async function post(req, server, { path, params, origin, teamRequest, hook, link, action }) {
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
    if (path === '/api/plugins/clients' || path === '/api/model-profiles') check(!params.size,'请仅选择工作空间 Client。')
    if (path === '/api/plugins') {
      // Resolve npm outside the SQLite transaction, then recheck the actor in it.
      const release = body.action === 'installNpm' ? await plugins.verify(access.current(req),body) : null
      return Response.json(execute(event => configurePlugins(access.current(req),body,event,release)))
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
