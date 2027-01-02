import { existsSync } from 'node:fs'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'
import { createPortfolio } from './portfolio.js'
import { documentHub, pageReads } from './page-reads.js'
import { ticketComposer } from './ticket-compose.js'
import { ticketCatalog } from './ticket-catalog.js'

// Keep the board's reads and time-based updates in one snapshot. Mutating
// endpoints use access.commandScope and never construct this directory.
export function createBoard(db, {
  plugins, access, preferences, executionSnapshot, store, catalog, directorySnapshot, views, work, layout, order,
  automations, notifications, artifacts, statistics, chats, links, workflowSnapshot, workflows, rules, capacity, repos, cli, manager,
}) {
  const portfolioFor = createPortfolio(db, { store, access, columns:layout, rules, routingProjection:work.routingProjection })
  function tools() {
    const os = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[process.platform]
    return { cliAvailable: existsSync(cli), manageAvailable: existsSync(manager), cliPlatform: (os ?? process.platform) + ' ' + process.arch }
  }
  const readPage = pageReads(db, { plugins, access, preferences, catalog, directorySnapshot,
    chats, statistics, views, notifications, portfolioFor, tools })
  const compose = ticketComposer(db, { store, access, layout, work, workflows })
  const page = db.transaction((req, selected, { view, agent }) => {
    if (view === 'session') return access.session(req)
    if (view === 'people') return access.people(req, selected)
    if (view === 'compose') return compose(req, selected)
    return readPage(req, selected, view, agent)
  })
  const full = db.transaction((req, selected, { directory, hub, agent }) => {
    const state = access.snapshot(req, selected ?? (hub === 'personal' || hub === 'documents' || hub === 'statistics' ? WORKSPACE_SCOPE : null))
    if (!state.user) return state
    state.preferences = preferences.read(state.user.id)
    const guest = state.user.guest
    check(!guest || (!directory && !hub),'访客只能查看已获授权的项目。',403)
    const workspace = state.projectId === WORKSPACE_SCOPE
    const project = workspace ? {...state,projectId:null,permissions:[]} : state
    const manage = state.permissions.includes('manage')
    if (state.projectId) automations.tick(state.projectId)
    const stateWork = work.snapshot(state)
    const columns = layout.snapshot(state.projectId)
    const portfolio = portfolioFor(state, stateWork.ticketActions)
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
    if (hub === 'statistics') state.statistics = statistics(state.user.id)
    if (hub === 'rules') state.ruleDirectory = automations.directory(state)
    if (hub === 'personal') state.personal = chats.personalIndex(state, portfolio.projectActions)
    if (hub === 'documents') Object.assign(state,documentHub(catalog,state))
    const resources = workspace ? {
      ...executionSnapshot(state.user), knowledge:catalog.documentIndex(WORKSPACE_SCOPE)
    } : catalog.snapshot(state.projectId,manage,state.user.id)
    return notifications.project({ ...state, ...(directory && {library:directorySnapshot(state, workspace && agent)}), savedViews: views.snapshot(state.user.id), ...resources,
      ...chats.snapshot(state), ...automations.snapshot(state), ...links.snapshot(project),
      repositories: project.projectId ? store.all(project.projectId,'repository') : [],
      ...ticketCatalog(store,layout,state.projectId),
      ...(manage && !workspace && {capacity:capacity(state.projectId),gitOptions:repos.options(state.projectId)}),
      artifacts: artifacts.snapshot(state.projectId, stateWork.assignments),
      ...stateWork, ...portfolio, ...columns, ...workflowSnapshot(state.projectId, manage, state.user.id),
      ...order.snapshot(state.projectId, stateWork.tickets, columns.boardColumns),
      ...tools() })
  })

  // Only the full board reconciles queued jobs and needs a write reservation.
  return (req, selected, options) => options.view == null
    ? full.immediate(req, selected, options)
    : page.deferred(req, selected, options)
}
