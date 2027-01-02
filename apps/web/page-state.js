import { canOpen, localView, pages, resolveView, routeProject } from "./pages.js"

export function triageFilter(params) {
  return { deferred: params.get("queue") === "deferred", project: params.get("project") || (params.get("scope") === "workspace" ? "without" : "") }
}

export function pageState(params) {
  const requested = resolveView(params)
  const libraryProject = requested === "workflows" ? params.get("project") : null
  const tab = libraryProject ? "overview" : requested
  const filters = tab === "triage" ? { triageScope:triageFilter(params) } : {}
  return { tab, libraryProject, filters, ticketId:params.get("ticket"),
    projectId:routeProject(tab,params.get("project")), board:null, navigatingUser:null, saving:false }
}

// Only workspace navigation survives a project switch by the same account.
export function resetPage(state, tab = "projects", user = null) {
  const { collections, expanded, openSaved, triageScope, notices, library, agentHistory } = state.filters
  const keep = user && user.id === state.board?.user?.id
  state.filters = keep ? { collections, expanded, openSaved, triageScope, notices, library, agentHistory } : {}
  state.board = null
  state.navigatingUser = keep ? user : null
  state.tab = tab
}

export function sameAuthority(a, b) {
  return !!a?.user && a.user.id === b?.user?.id && a.user.admin === b.user.admin &&
    a.user.guest === b.user.guest && a.projectId === b.projectId && a.scope === b.scope &&
    JSON.stringify(a.permissions) === JSON.stringify(b.permissions)
}

export function sameScope(state, board) {
  return board?.projectId === state.projectId && sameAuthority(board,state.board)
}

export function pageTarget({tab, board, projectId, ticketId}) {
  const item = board.projects.find(p => p.id === projectId)
  if (!canOpen(tab,board)) tab = item && localView(tab) ? "overview" : "projects"
  if (!item && pages[tab].scope === "project") tab = "projects"
  const ticket = tab === "ticket" && board.tickets.find(t => t.id === ticketId)
  const missing = tab === "ticket" && !ticket
  if (missing) tab = item ? "board" : "issues"
  return { tab, ticket, missing, project:localView(tab) && item }
}

export function pageUrl(href, {tab, projectId:id, ticketId, filters}, push = false) {
  const url = new URL(href)
  const previous = url.searchParams.get("view") || "projects"
  const hub = pages[tab].detail
  const scopedHub = hub && previous === tab && url.searchParams.get("project") === id
  const mine = tab==="documents" && url.searchParams.get("private")==="1"
  if (!mine) url.searchParams.delete("private")
  if (!(hub === "chat" && scopedHub) && (tab !== "chat" || url.searchParams.get("project") !== id)) url.searchParams.delete("chat")
  const workspaceAgent = pages[tab].agent && previous === tab && !push
  if (!workspaceAgent && (tab !== "bots" || url.searchParams.get("project") !== id)) url.searchParams.delete("agent")
  if (!mine && !(hub === "doc" && scopedHub) && (tab !== "knowledge" || url.searchParams.get("project") !== id)) url.searchParams.delete("doc")
  if (tab !== "devices" || url.searchParams.get("project") !== id) url.searchParams.delete("device")
  if (tab !== "skills" || url.searchParams.get("project") !== id) {
    url.searchParams.delete("skill")
    url.searchParams.delete("revision")
  }
  if (!pages[tab].collection || previous !== tab || (tab === "board" && url.searchParams.get("project") !== id)) {
    url.searchParams.delete("layout")
    url.searchParams.delete("saved")
  }
  if (tab !== "ticket" || url.searchParams.get("ticket") !== ticketId) {
    for (const key of ["thread", "activity", "assignment", "artifact"]) url.searchParams.delete(key)
  }
  if (tab === "ticket" && ticketId) url.searchParams.set("ticket", ticketId)
  else url.searchParams.delete("ticket")
  const triage = tab === "triage" && filters.triageScope?.project
  if (tab === "triage" && filters.triageScope?.deferred) url.searchParams.set("queue","deferred")
  else url.searchParams.delete("queue")
  if (triage === "without") url.searchParams.set("scope","workspace")
  else url.searchParams.delete("scope")
  if (triage && triage !== "without") url.searchParams.set("project", triage)
  else if (id && (localView(tab) && tab !== "ticket" || scopedHub)) url.searchParams.set("project", id)
  else url.searchParams.delete("project")
  if (tab === "projects") url.searchParams.delete("view")
  else url.searchParams.set("view", tab)
  return url
}
