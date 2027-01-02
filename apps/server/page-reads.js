import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'
import { scopeActions } from './portfolio.js'
import { ticketLinks } from './storage/ticket-index.js'

const pages = new Set(['projects','directory','statistics','personal','documents','preferences','plugins'])

export function documentHub(catalog, { user, projects }) {
  return {
    documents:projects.map(({id}) => ({projectId:id, ...catalog.documents(id)})),
    workspaceDocuments:catalog.workspaceDocuments(user),
    privateDocuments:catalog.privateDocuments(user),
  }
}

// A page read never infers the first accessible project or runs the work queue.
// A project in the document hub selects the article activity, not the audience.
export function pageReads(db, { plugins, access, preferences, catalog, directorySnapshot,
  chats, statistics, views, notifications, portfolioFor, tools }) {
  const links = ticketLinks(db)
  return (req, projectId, view, agent) => {
    check(pages.has(view), '未知的页面。')
    const initial = access.session(req)
    const { user } = initial
    if (!user) return initial
    check(!user.guest, '访客只能查看已获授权的项目。', 403)
    const workspace = projectId === WORKSPACE_SCOPE
    check(workspace || (projectId && view === 'documents'), '请选择有效的页面范围。')
    const permissions = access.scopePermissions(user,projectId)
    const {projects, profiles} = access.projectList(user.id)
    const state = { ...initial, view, projectId, permissions, projects,
      preferences:preferences.read(user.id) }

    if (view === 'plugins') return {...state,...plugins.list(user)}
    if (view === 'projects') {
      const { stats, reviews, triage, workIndex, projectActions, workspaceActions } = portfolioFor(state)
      const { notifications:summary } = notifications.project({user,workIndex})
      return { ...state, profiles, stats, projectActions, workspaceActions, notifications:summary,
        savedViews:views.snapshot(user.id), reviewCount:reviews.length, triageCount:triage.length,
        workIndex:workIndex.map(({id,number,projectId,title,status,updatedAt,needsCheck,pinned}) =>
          ({id,number,projectId,title,status,updatedAt,needsCheck,pinned})) }
    }

    const grants = access.projectPermissions(user.id)
    state.projectActions = Object.fromEntries(projects.map(({id}) => [id,scopeActions(grants.get(id))]))
    state.workspaceActions = scopeActions(workspace ? permissions : access.scopePermissions(user,WORKSPACE_SCOPE))
    let runs
    if (view === 'statistics') {
      state.statistics = statistics(user.id)
      runs = state.statistics
    }
    if (view === 'documents') {
      const hub = documentHub(catalog,state)
      if (!workspace) {
        const {knowledge,knowledgeFolders} = hub.documents.find(d => d.projectId === projectId)
        Object.assign(state,{knowledge,knowledgeFolders,knowledgeActivity:catalog.documentActivity(projectId)})
      }
      Object.assign(state,hub)
    }
    if (view === 'directory' || view === 'personal') {
      const users = access.visibleUsers(user)
      state.library = directorySnapshot({user,projects,users},view === 'directory' && agent)
      Object.assign(state,tools())
      if (view === 'personal') state.personal = chats.personalIndex(state,state.projectActions)
      else if (agent) runs = state.library.items.find(item=>item.activity)?.activity
    }
    return { ...state, workIndex:links(user.id,runs) }
  }
}
