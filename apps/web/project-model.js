// An edit always takes the revision and the other fields from the same project.
// Creation never inherits the current project's owner, overview or revision.
export function profileCommand(board, changes) {
  const id = board?.projectId
  if (board && (!id || !board.permissions.includes("manage"))) throw Error("需要项目管理权限。")
  const profile = board?.profiles[id]
  const current = board && { ...profile, name:board.projects.find(p => p.id === id).name, overview:board.overview }
  const { name, overview, status, priority, startDate, targetDate, leadId } = { ...current, ...changes }
  const data = { name, overview, status, priority, startDate:startDate || null, targetDate:targetDate || null }
  if (!board) return { path:"/projects", data }
  return { path:"profile", data:{ ...data, revision:profile.revision, leadId:leadId || null }, success:"项目已更新" }
}

export function projectState({ board, filters }) {
  const { projectId, user } = board
  const previous = filters.project
  if (previous?.projectId === projectId && previous.userId === user.id) return previous
  return filters.project = { projectId, userId:user.id, closed:{}, query:"", mode:"all", folded:new Set() }
}

export function goalProgress({ goals, tickets }) {
  const groups = new Map(goals.map(({ id, title }) => [id, { id, title, total:0, accepted:0 }]))
  for (const ticket of tickets) {
    if (ticket.status === "duplicate") continue
    const id = ticket.goalId ?? null
    if (!groups.has(id)) groups.set(id, { id, title:"未归类", total:0, accepted:0 })
    const group = groups.get(id)
    group.total++
    if (ticket.status === "accepted") group.accepted++
  }
  return [...groups.values()]
}

export function showTickets({ filters, navigate }, status = "", goalId = "") {
  Object.assign(filters, { status, goalId, query:"" })
  navigate("board")
}
