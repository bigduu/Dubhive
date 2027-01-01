import { workspaceExecution } from './workspace-execution.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { commandContext, selectedContext } from './workspace-context.js'
import { Database } from 'bun:sqlite'
import { homedir } from 'node:os'
import { mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { clientEndpoint, pairingCommands } from './client-endpoint.js'
import { teamEndpoint, teamSignInGuard } from './team-endpoint.js'
import { agentDrafts } from './agent-drafts.js'
import { ticketDrafts } from './ticket-drafts.js'
import { personalPreferences } from './preferences.js'
import { createAccess } from './access.js'
import { records, check } from './data.js'
import { createLibrary } from './library.js'
import { runtimePool } from './runtime-pool.js'
import { createCatalog } from './catalog.js'
import { createColumns } from './columns.js'
import { createOrder } from './order.js'
import { projectEvents } from './events.js'
import { createWorkflows } from './workflows.js'
import { usageIndex } from './statistics.js'
import { workspaceSearch } from './search.js'
import { ticketContexts } from './ticket-context.js'
import { createWork } from './work.js'
import { createViews } from './views.js'
import { configureCatalog, ticketCatalog } from './ticket-catalog.js'
import { defineField } from './ticket-fields.js'
import { tableEdit, tableUndo } from './table.js'
import { createArtifacts } from './artifacts.js'
import { createNotifications } from './notifications.js'
import { executionPolicy } from './capacity.js'
import { createChats } from './chats.js'
import { automationStore } from './automation-store.js'
import { repositories } from './repositories.js'
import { createConnections } from './connections.js'
import { createAutomations } from './automations.js'

const root = resolve(import.meta.dir, '../..')
const maxJson = 2 * 1024 * 1024
const clientPath = /^\/api\/client\/(register|poll|start|progress|report|identity|publication)$/

function protectedResponse(response) {
  const h = response.headers
  h.set('Cache-Control', 'no-store')
  h.set('X-Content-Type-Options', 'nosniff')
  h.set('Referrer-Policy', 'no-referrer')
  h.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'")
  return response
}

export function createServer({
  home = process.env.DUBHIVE_HOME ?? join(homedir(), '.dubhive', 'server'),
  port = Number(process.env.DUBHIVE_PORT ?? '4317'),
  clientPort = process.env.DUBHIVE_CLIENT_PORT === undefined ? null : Number(process.env.DUBHIVE_CLIENT_PORT),
  clientUrl = process.env.DUBHIVE_CLIENT_URL,
  clientBind = process.env.DUBHIVE_CLIENT_BIND ?? '0.0.0.0',
  teamUrl = process.env.DUBHIVE_TEAM_URL,
  teamBind = process.env.DUBHIVE_TEAM_BIND ?? '0.0.0.0',
  teamCert = process.env.DUBHIVE_TEAM_CERT,
  teamKey = process.env.DUBHIVE_TEAM_KEY,
  web = join(root, 'apps/web'),
  cli = join(root, 'dist/dubhive'),
  manager = join(root, 'dist/dubhive-manage'),
} = {}) {
  check(clientPort === null || (Number.isInteger(clientPort) && clientPort >= 0 && clientPort <= 65535 &&
    (clientPort === 0 || clientPort !== port)), 'Client 端口无效或与 Web 端口重复。')
  const team = teamEndpoint(teamUrl, teamBind, teamCert, teamKey)
  const signIn = teamSignInGuard()
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const endpoint = clientEndpoint(home, clientUrl, clientBind)
  if (team?.port) check(![port, clientPort, endpoint?.port].includes(team.port), '团队访问需要独立端口。')
  const db = new Database(join(home, 'space.sqlite'), { create: true })
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  // Capture loss of the last access path in the same transaction as the
  // change. A quick removal and re-grant between polls must not revive work.
  const access = createAccess(db, () => {
    catalog.invalidatePairings()
    library.invalidate()
    views.unshareDeparted()
    work.recheck()
    chats.recheck()
    links.recheck()
    automations.recheck()
  })
  const preferences = personalPreferences(db)
  const views = createViews(db, access)
  const { store, snapshot:executionSnapshot } = workspaceExecution(db,records(db))
  const drafts = ticketDrafts(db, access, store)
  const personalAgents = agentDrafts(db, access, store)
  const catalog = createCatalog(db, store, access)
  const workflows = createWorkflows(store, db)
  const rules = automationStore(db)
  const artifacts = createArtifacts(db, store, access)
  const work = createWork(db, store, access, workflows, rules, artifacts)
  const notifications = createNotifications(db, store, access, rules)

  const layout = createColumns(store, access)
  const tickets = ticketContexts(db,store,access,work,layout,rules)
  const policy = executionPolicy(db,store)
  const chats = createChats(db, store, access, work, layout)
  const order = createOrder(store, work)
  const events = projectEvents(access, work)
  const automations = createAutomations(db, store, access, work, layout, rules)

  const library = createLibrary(db,store,access,catalog,p=>{
    work.recheck(p)
    chats.recheck(p)
    automations.recheck(p)
  })
  const search = workspaceSearch(db,library)
  const statistics = usageIndex(db)
  const repos = repositories(store,access,rules,db)
  const links = createConnections(db, store, access, work, layout, rules, automations, repos)
  const pool = runtimePool(db,store,policy,chats)
  const board = db.transaction((req, selected, directory, hub, agent) => {
    const state = access.snapshot(req, selected ?? (hub === 'personal' || hub === 'documents' || hub === 'statistics' ? WORKSPACE_SCOPE : null))
    if (!state.user) return state
    state.preferences = preferences.read(state.user.id)
    const guest = state.user.guest
    check(!guest || (!directory && !hub),'访客只能查看已获授权的项目。',403)
    const workspace = state.projectId === WORKSPACE_SCOPE
    const project = workspace ? {...state,projectId:null,permissions:[]} : state
    const manage = state.permissions.includes('manage')
    if (state.projectId) automations.tick(state.projectId)
    if (state.user.admin) state.teamUrl = publicWeb ?? null
    const stateWork = work.snapshot(state.projectId, state.permissions.includes('dispatch'), state)
    const columns = layout.snapshot(state.projectId)
    const portfolio = work.portfolio(state, stateWork.ticketActions)
    if (guest) {
      // Do not materialize workspace catalogs or execution settings for a guest.
      const assignments = stateWork.assignments.map(({id,ticketId,generation,kind,botName,status,
        createdAt,startedAt,completedAt,updatedAt,summary,submitterName,decision,outcome}) =>
        ({id,ticketId,generation,kind,botName,status,createdAt,startedAt,completedAt,updatedAt,
          summary,submitterName,decision,outcome}))
      return notifications.project({...state,...stateWork,...portfolio,...columns,assignments,
        ...order.snapshot(state.projectId,stateWork.tickets,columns.boardColumns),
        savedViews:[],bots:[],devices:[],projectSkills:[],knowledge:[],knowledgeFolders:[],knowledgeActivity:{},
        chats:[],leadBotId:null,squads:[],automations:[],waitMembers:[],connections:[],repositories:[],
        ticketFields:[],workflows:[],workflowTemplates:[],workflowSettings:{revision:0,defaultId:null},
        artifacts:artifacts.snapshot(state.projectId,stateWork.assignments),cliAvailable:false,manageAvailable:false})
    }
    // These extra projections use only the server's current membership list.
    // Fetch them on their own pages, never on unrelated board polls.
    if (hub === 'statistics') state.statistics = statistics(state.projects)
    if (hub === 'rules') state.ruleDirectory = automations.directory(state)
    if (hub === 'personal') state.personal = chats.personalIndex(state, portfolio.projectActions)
    if (hub === 'documents') {
      state.documents = state.projects.map(({id:projectId}) => ({
        projectId, knowledge:catalog.documentIndex(projectId), knowledgeFolders:store.all(projectId,'knowledge-folder'),
      }))
      state.workspaceDocuments = catalog.workspaceDocuments(state.user)
      state.privateDocuments = catalog.privateDocuments(state.user)
    }
    const resources = workspace ? {
      ...executionSnapshot(state.user), knowledge:catalog.documentIndex(WORKSPACE_SCOPE)
    } : catalog.snapshot(state.projectId,manage,state.user.id)
    const os = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[process.platform]
    return notifications.project({ ...state, ...(directory && {library:library.snapshot(state, workspace && agent)}), savedViews: views.snapshot(state.user.id), ...resources,
      ...chats.snapshot(project), ...(workspace && chats.collaboration.snapshot(state)), ...automations.snapshot(state), ...links.snapshot(project),
      repositories: project.projectId ? store.all(project.projectId,'repository') : [],
      ...ticketCatalog(store,layout,state.projectId),
      ...(manage && !workspace && {capacity:policy.capacity(state.projectId),gitOptions:repos.options(state.projectId)}),
      artifacts: artifacts.snapshot(state.projectId, stateWork.assignments),
      ...stateWork, ...portfolio, ...columns, ...workflows.snapshot(state.projectId, manage, state.user.id),
      ...order.snapshot(state.projectId, stateWork.tickets, columns.boardColumns),
      cliAvailable: existsSync(cli), manageAvailable: existsSync(manager), cliPlatform: (os ?? process.platform) + ' ' + process.arch })
  })

  function mutate(req, path, b, origin, event) {
    const client = clientPath.exec(path)
    if (client) {
      if (client[1] === 'register') return catalog.register(b,library.registered)
      const auth = catalog.authenticate(req.headers.get('authorization'), client[1])
      const original=pool.direct(auth)
      if (client[1] === 'poll') {
        if (original) automations.tick(original.project)
        event.projects=repos.refresh(auth.device.id,b.gitPool)
        for (const p of event.projects) {
          work.recheck(p)
          chats.recheck(p)
          automations.recheck(p)
        }
      }
      if (client[1] !== 'poll' || catalog.refresh(auth, b)) {
        if (client[1] === 'poll') pool.sync(auth.device)
        if (original) Object.assign(event, { project: original.project, action: client[1] })
      }
      if (client[1] === 'identity') return { ok: true, deviceId: auth.device.id, projectId: auth.project }
      if (client[1] === 'publication') {
        return repos.publication(auth,original,b,event)
      }
      const result = pool.route(client[1], auth, b, event)
      if (client[1] === 'poll' && b.canPublish === true && !b.executing && !result.job) {
        const publication = repos.nextPublication(auth,original,b)
        if(publication) return {...result,publication}
      }
      if (client[1] === 'poll' && b.supportsRefresh === true && !b.executing && !result.job && auth.device.refreshId) {
        return { ...result, refreshId: auth.device.refreshId }
      }
      return result
    }
    if (path==='/api/search') return search(access.snapshot(req),b.query)
    const user = access.current(req)
    if (path === '/api/account/agent-drafts') return personalAgents(user,b)
    if (path === '/api/account/ticket-drafts') return drafts(user,b)
    if (path === '/api/account/preferences') return preferences.save(user,b)
    check(!user?.guest || path.startsWith('/api/projects/') || path==='/api/notifications',
      '访客只能查看已获授权的项目。',403)
    const moving = /^\/api\/tickets\/([^/]+)\/move$/.exec(path)
    if (moving) return tickets.move(req,moving[1],b,event)
    const resource = /^\/api\/library\/(grant|revoke|use|unuse|member|pair|skills|bots|devices\/[^/]+\/(?:refresh|revoke))$/.exec(path)
    if (resource) {
      const result=library.command(user,resource[1],b,event,origin)
      if (resource[1]==='pair') {
        if (devices) result.clientPort=devices.port
        pairingCommands(result,origin,remote)
      }
      return result
    }
    const sharedDoc = /^\/api\/workspace\/(knowledge(?:\/(?:folders|restore|history|discussion|comment))?)$/.exec(path)
    if (sharedDoc) return catalog.workspaceDocument(user,sharedDoc[1],b)
    const privateDoc = /^\/api\/me\/(knowledge(?:\/(?:folders|restore|history|publish|search))?)$/.exec(path)
    if (privateDoc) return catalog.privateDocument(user,privateDoc[1],b)
    if (path === '/api/tickets/undo') return tableUndo(req, b, access, work, store, event)
    if (path === '/api/tickets/edit') return tableEdit(req, b, access, work, store, event)
    if (path === '/api/notifications') return notifications.command(user, b)
    const view = /^\/api\/views(?:\/([^/]+)(\/delete)?)?$/.exec(path)
    if (view) return views.command(user, view[1], !!view[2], b, event)
    const [p, route] = commandContext(path)
    if (p === WORKSPACE_SCOPE) check(b.projectId == null, '工单或对话的上下文不一致。',409)
    // Opening a ticket needs no directory snapshot, project notification or execution update.
    const personal = /^tickets\/([^/]+)\/(follow|read|pin)$/.exec(route)
    if (personal) return work.subscription(user, p, personal[1], personal[2], b)
    const scope = access.snapshot(req, p)
    check(scope.user, '请先登录。', 401)
    check(!user.guest,'访客只能查看项目内容。',403)
    if (route.startsWith('collaboration/')) {
      Object.assign(event,{ project:p, action:route })
      return chats.collaboration.command(scope,route,b)
    }
    if (route === 'knowledge/history' || route === 'knowledge/discussion') return catalog.manage(scope,route,b,origin)
    if (route.startsWith('chats/')) {
      if (route === 'chats/ticket') Object.assign(event, { project:p, action:'tickets' })
      return chats.command(scope, route, b)
    }
    Object.assign(event, { project: p, action: route })
    if (route === 'repositories') {
      const repo=repos.save(scope,b)
      work.recheck(p)
      chats.recheck(p)
      automations.recheck(p)
      return repo
    }
    if (route === 'repositories/retry') return repos.retry(scope,b)
    if (route === 'connections') return links.command(scope,b)
    if (route === 'automations' || route.startsWith('automations/')) return automations.command(scope, route, b, links.bind)
    if (route === 'capacity') return policy.configure(scope,b)
    const upload = /^tickets\/([^/]+)\/artifacts$/.exec(route)
    if (upload) return artifacts.upload(scope, upload[1], b)
    if (route === 'workflows' || route.startsWith('workflows/')) {
      const result = workflows.command(scope, route, b)
      if (route === 'workflows') {
        work.recheck(p === WORKSPACE_SCOPE ? null : p)
        automations.recheck(p === WORKSPACE_SCOPE ? null : p)
      }
      return result
    }
    if (route === 'ticket-catalog') return configureCatalog(store,layout,scope,b)
    if (route === 'ticket-fields') return defineField(store, scope, b)
    if (route === 'columns') return layout.save(scope, b)
    const move = /^tickets\/([^/]+)\/order$/.exec(route)
    if (move) return order.move(scope, move[1], b, layout.snapshot(p).boardColumns)
    if (route === 'goals' || route === 'tickets' || route.startsWith('tickets/')) {
      if (route === 'tickets/intake' && b.paused === false) automations.tick(p)
      return work.command({ ...scope, ...layout.snapshot(p) }, route, b)
    }
    const result = library.projectCommand(scope, route, b, origin, event)
    if (route === 'pair') {
      if (devices) result.clientPort = devices.port
      pairingCommands(result, origin, remote)
    }
    if (route === 'bots' || route.endsWith('/revoke')) {
      work.recheck(p)
      chats.recheck(p)
      automations.recheck(p)
    }
    return result
  }

  async function route(req, server, clientsOnly) {
    const actualPort = server.port
    const host = req.headers.get('host')
    const teamRequest = server === teamServer
    const secure = server === direct || teamRequest
    const origin = (secure ? 'https://' : 'http://') + host
    const validHost = teamRequest ? origin === publicWeb : secure ? origin === remote.url :
      host === '127.0.0.1:' + actualPort || host === 'localhost:' + actualPort
    const url = new URL(req.url)
    const path = url.pathname
    const hook = req.method === 'POST' && /^\/api\/hooks\/([a-f0-9-]{36})$/.exec(path)
    const link = req.method === 'POST' && /^\/api\/links\/([a-f0-9-]{36})$/.exec(path)
    const requireOrigin = teamRequest && req.method === 'POST' && !hook && !link
    const landing = req.method === 'GET' && path === '/'
    check(validHost && (req.headers.get('origin') === origin || (!requireOrigin && !req.headers.has('origin')))
      && (landing || req.headers.get('sec-fetch-site') !== 'cross-site'), '服务地址与当前端口不匹配。', 403)
    if (teamRequest) {
      check(path !== '/api/setup', '请在服务器本机完成首次初始化。', 403)
      check(!clientPath.test(path), '操作不存在。', 404)
    }
    // Device listeners share the same authentication, queue and
    // transaction boundary, but has no account, project UI or file routes.
    if (clientsOnly) check(req.method === 'POST' && clientPath.test(path), '操作不存在。', 404)
    if (req.method === 'GET') {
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
        const snapshot = board.immediate(req, selectedContext(url.searchParams), url.searchParams.get('library')==='1', url.searchParams.get('hub'), url.searchParams.get('agent'))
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
    const authenticate = () => access.auth(req, path, body, publicWeb ?? origin)
    const login = ['/api/login', '/api/invitations/accept', '/api/account/reset', '/api/account/password']
    const handled = teamRequest && login.includes(path)
      ? await signIn(server.requestIP(req)?.address, authenticate) : await authenticate()
    if (handled) {
      if (login.includes(path) || ['/api/logout', '/api/account/revoke', '/api/teams'].includes(path) ||
          path.startsWith('/api/users/') || path.endsWith('/grants')) events.recheck()
      const edit = /^\/api\/projects\/([^/]+)\/profile-field$/.exec(path)
      if (edit) events.notify(edit[1], 'profile-field')
      return handled
    }
    const event = {}
    const result = commit.immediate(req, path, body, teamRequest ? 'http://127.0.0.1:' + localPort : origin, event)
    if (event.project) events.notify(event.project, event.action)
    for (const project of event.projects ?? []) events.notify(project, 'edit')
    return Response.json(result)
  }

  const commit = db.transaction((req, path, body, origin, event) => {
    const result = mutate(req, path, body, origin, event)
    if (event.project && !['poll','progress'].includes(event.action)) automations.tick(event.project)
    for (const project of event.projects ?? []) automations.tick(project)
    return result
  })
  const listen = (port, clientsOnly, secure) => Bun.serve({
    hostname: secure?.hostname ?? '127.0.0.1', tls: secure?.tls, port, development: false, maxRequestBodySize: maxJson,
    async fetch(req, server) {
      try { return protectedResponse(await route(req, server, clientsOnly)) }
      catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500
        if (status === 500) console.error('Dubhive request failed', error.name, error.code ?? '')
        return protectedResponse(Response.json({ error: status === 500 ? '操作未完成，请稍后重试。' : error.message }, { status }))
      }
    },
  })
  let server, devices, direct, remote, teamServer, publicWeb, localPort
  try {
    server = listen(port, false)
    localPort = server.port
    if (clientPort != null) devices = listen(clientPort, true)
    if (endpoint) {
      direct = listen(endpoint.port, true, endpoint)
      remote = { url: endpoint.origin(direct.port), pin: endpoint.pin }
    }
    if (team) {
      teamServer = listen(team.port, false, team)
      publicWeb = team.origin(teamServer.port)
    }
  } catch (error) {
    teamServer?.stop(true)
    direct?.stop(true)
    devices?.stop(true)
    server?.stop(true)
    db.close()
    throw error
  }
  const timer = setInterval(() => {
    try {
      for (const project of automations.due()) {
        if (automations.tick.immediate(project)) events.notify(project, 'automations')
      }
    } catch (error) { console.error('自动化调度失败', error.name, error.code ?? '') }
  }, 1000)
  timer.unref()
  return {
    url: 'http://127.0.0.1:' + server.port,
    teamUrl: publicWeb ?? null,
    clientUrl: remote?.url ?? (devices ? 'http://127.0.0.1:' + devices.port : null),
    async stop() {
      clearInterval(timer)
      await Promise.all([server.stop(true), devices?.stop(true), direct?.stop(true), teamServer?.stop(true)])
      db.close()
    },
  }
}

if (import.meta.main) {
  const app = createServer()
  console.log('Dubhive · 枢巢  ' + app.url)
  if (app.teamUrl) console.log('Dubhive · Team Web  ' + app.teamUrl)
  if (app.clientUrl) console.log('Dubhive · Client API  ' + app.clientUrl)
  const stop = () => app.stop().then(() => process.exit(0))
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}
