// Project names can repeat. Make destinations unambiguous before publishing.
export function projectLabel(project, projects) {
  return projects.some(p => p.id !== project.id && p.name === project.name)
    ? project.name + " · " + project.id.slice(0,8) : project.name
}

const workspaceQueue = { id: null, name: "无项目" }
export const unscoped = id => id === null
export const scopeActions = (board, id) => unscoped(id) ? board.workspaceActions : board.projectActions[id]
export const loadedScope = (board, id) => board.projectId === id && (!unscoped(id) || board.scope === "workspace")
export const contextParams = id => unscoped(id) ? { scope:"workspace" } : { project:id }
export const contextRoot = id => unscoped(id) ? "/workspace" : "/projects/" + encodeURIComponent(id)

// Keep a real project named “无项目” visually distinct from workspace visibility.
const destination = (p, all) => unscoped(p.id) ? workspaceQueue : { id:p.id, name:projectLabel(p,all) }

export function ticketDestinations(board) {
  const all = board.user?.guest ? board.projects : [workspaceQueue, ...board.projects]
  return all.map(p => destination(p, all))
}

export function ticketDestination(board) {
  const all = [workspaceQueue, ...board.projects]
  return destination(all.find(p => p.id === board.projectId), all)
}

export function ticketUrl({id}) {
  const url = new URL(location.href)
  url.hash = ""
  url.search = new URLSearchParams({ view:"ticket", ticket:id })
  return url
}
