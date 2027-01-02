import { pluginSetup } from './plugin-setup.js'
import { runtimeRegistry } from './runtime-registry.js'
import { workspaceExecution } from './workspace-execution.js'
import { openDatabase } from './storage/database.js'
import { homedir } from 'node:os'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { clientEndpoint } from './client-endpoint.js'
import { teamEndpoint } from './team-endpoint.js'
import { agentDrafts } from './agent-drafts.js'
import { ticketDrafts } from './ticket-drafts.js'
import { personalPreferences } from './preferences.js'
import { createAccess } from './access.js'
import { check } from './data.js'
import { records } from './storage/records.js'
import { createLibrary } from './library.js'
import { runtimePool } from './runtime-pool.js'
import { createProjectSkills } from './project-skills.js'
import { createCatalog } from './catalog.js'
import { createColumns } from './columns.js'
import { createOrder } from './order.js'
import { progressReader } from './storage/assignment-index.js'
import { projectEvents } from './events.js'
import { createWorkflows } from './workflows.js'
import { usageIndex } from './statistics.js'
import { workspaceSearch } from './search.js'
import { ticketContexts } from './ticket-context.js'
import { createWork } from './work.js'
import { createViews } from './views.js'
import { createBoard } from './board.js'
import { createArtifacts } from './artifacts.js'
import { createNotifications } from './notifications.js'
import { executionPolicy } from './capacity.js'
import { createChats } from './chats.js'
import { automationStore } from './storage/automation.js'
import { repositories } from './repositories.js'
import { createConnections } from './connections.js'
import { createAutomations } from './automations.js'

import { httpListeners } from './http.js'
import { clientCommands } from './client-commands.js'
import { memberCommands, scopedCommands, commandTransaction } from './commands.js'

const root = resolve(import.meta.dir, '../..')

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
  npmFetch,
  web = join(root, 'apps/web'),
  cli = join(root, 'dist/dubhive'),
  manager = join(root, 'dist/dubhive-manage'),
} = {}) {
  check(clientPort === null || (Number.isInteger(clientPort) && clientPort >= 0 && clientPort <= 65535 &&
    (clientPort === 0 || clientPort !== port)), 'Client 端口无效或与 Web 端口重复。')
  const team = teamEndpoint(teamUrl, teamBind, teamCert, teamKey)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const endpoint = clientEndpoint(home, clientUrl, clientBind)
  if (team?.port) check(![port, clientPort, endpoint?.port].includes(team.port), '团队访问需要独立端口。')
  const db = openDatabase(join(home, 'space.sqlite'))
  // Capture loss of the last access path in the same transaction as the
  // change. A quick removal and re-grant between polls must not revive work.
  const access = createAccess(db, () => {
    registry.invalidatePairings()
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
  const registry = runtimeRegistry(db, store, access.allowed, npmFetch)
  const skills = createProjectSkills(db, store)
  const catalog = createCatalog(db, store, access, skills.snapshot)
  const { snapshot:workflowSnapshot, command:workflowCommand, ...workflows } = createWorkflows(store, db, access.authorize)
  const rules = automationStore(db)
  const artifacts = createArtifacts(db, store, access)
  const layout = createColumns(store, access)
  const work = createWork(db, store, access, { columns:layout, workflows, rules, artifacts })
  const notifications = createNotifications(db, store, access, rules)

  const tickets = ticketContexts(db,store,access,work.transfer,layout,rules)
  const { capacity, configure:configureCapacity, limit } = executionPolicy(db,store)
  const chats = createChats(db, store, access, work.chats)
  const order = createOrder(store, work.order)
  const events = projectEvents(access, progressReader(db))
  const automations = createAutomations(db, store, access, rules, work.automation)

  function recheck(project) {
    work.recheck(project)
    chats.recheck(project)
    automations.recheck(project)
  }
  const library = createLibrary(db, store, access, { pair:registry.pair, saveSkill:skills.save }, recheck)
  const search = workspaceSearch(db,library.snapshot)
  const statistics = usageIndex(db)
  const repos = repositories(store,access,rules,db)
  const links = createConnections(db, store, access, rules, {
    createTicket:work.createTicket, signal:automations.signal, enablePublishing:repos.enable,
  })
  const pool = runtimePool(db, store, limit(chats.client))

  const addresses = {}
  const board = createBoard(db, {
    plugins:registry.plugins,
    access, preferences, executionSnapshot, store, catalog, directorySnapshot:library.snapshot, views, work:work.board, layout, order,
    automations, notifications, artifacts, statistics, chats:chats.board, links, workflowSnapshot, workflows, rules, capacity, repos, cli, manager,
  })
  const scoped = scopedCommands({ chatCommand:chats.command, projectDocument:catalog.projectDocument,
    repos, recheck, links, automations, configureCapacity, artifacts, workflowCommand, store, layout, order,
    ticketCommand:work.command, recheckWork:work.recheck, projectResource:library.projectCommand, addresses })
  function configurePlugins(user, input, event, release) {
    return registry.plugins.command(user,input,device => {
      registry.saveCapabilities(device)
      pool.sync(device,undefined,true)
    }, () => {
      recheck()
      event.refresh = true
    }, release)
  }
  const setup = pluginSetup(db,registry.plugins)
  const member = memberCommands({ access, setup, search, personalAgents, drafts, preferences, tickets,
    resourceCommand:library.command, catalog, addresses, editTicket:work.editTicket, subscription:work.subscription, store, notifications, views, scoped })
  const client = clientCommands({ registry, setup, registered:library.registered, pool, repos, tick:automations.tick, recheck })
  const execute = commandTransaction(db, automations, events)
  const listen = httpListeners({ access, setup, plugins:registry.plugins, configurePlugins, tickets, artifacts, board, events, links, automations,
    execute, member, client, addresses, web, manager, cli })
  let server, devices, direct, teamServer
  try {
    server = listen(port, 'local')
    addresses.local = 'http://127.0.0.1:' + server.port
    if (clientPort != null) {
      devices = listen(clientPort, 'client')
      addresses.clientPort = devices.port
    }
    if (endpoint) {
      direct = listen(endpoint.port, 'remote', endpoint)
      addresses.remote = { url: endpoint.origin(direct.port), pin: endpoint.pin }
    }
    if (team) {
      teamServer = listen(team.port, 'team', team)
      addresses.teamUrl = team.origin(teamServer.port)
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
    url: addresses.local,
    teamUrl: addresses.teamUrl ?? null,
    clientUrl: addresses.remote?.url ?? (devices ? 'http://127.0.0.1:' + devices.port : null),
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
