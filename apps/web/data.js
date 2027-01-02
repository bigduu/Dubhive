import { contextParams, loadedScope } from "./workspace-context.js"

export async function api(path, data, signal) {
  const timeout = AbortSignal.timeout(12000)
  const response = await fetch("/api" + path, {
    method: data ? "POST" : "GET", body: data && JSON.stringify(data),
    headers: data && { "Content-Type": "application/json" },
    keepalive: ["/account/ticket-drafts","/account/agent-drafts","/account/preferences"].includes(path),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: "no-store",
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error || "服务暂时无法处理，请稍后重试。"), { status: response.status })
  }
  return result
}

export function editorReads(actor, currentActor, send = api) {
  async function read(id, view) {
    const params = new URLSearchParams({ ...contextParams(id), view })
    const next = await send("/board?" + params)
    if (!actor || currentActor() !== actor || next.user?.id !== actor || !loadedScope(next, id))
      throw new Error("登录或项目权限已变化，请重新打开。")
    return next
  }
  return {
    projectPeople: async id => (await read(id, "people")).leadCandidates,
    loadComposer: id => read(id, "compose"),
  }
}

export class SessionChanged extends Error {}

export async function loadSnapshot({ actor, tickets, projectId, ticket, discover, page, full }, signal, send = api) {
  const get = async path => {
    signal.throwIfAborted()
    const result = await send(path, undefined, signal)
    signal.throwIfAborted()
    return result
  }
  const session = () => get("/board?view=session")
  if (!ticket && !actor && (!projectId || discover)) {
    const initial = await session()
    if (!initial.user) return { snapshot: initial }
    actor = initial.user
    if (actor.guest) return { snapshot: await snapshot(null) }
  }

  async function snapshot(id) {
    // A guest landing page uses the server's default accessible project.
    const guestHome = !ticket && actor?.guest && !id
    const query = new URLSearchParams(guestHome ? {} : contextParams(id))
    if (!guestHome && !ticket) {
      page(query)
      if (full) query.delete("view")
    }
    const next = await get("/board" + (query.size ? "?" + query : ""))
    if (!next.user) return next
    if (actor && actor.id !== next.user.id) throw new SessionChanged()
    if (!guestHome && !loadedScope(next, id)) throw Object.assign(new Error(), { status: 403 })
    return next
  }

  // A deep link may name a stale project. Locate the ticket before reading
  // that project's data. An open ticket can also move between refreshes.
  if (!ticket) return { snapshot: await snapshot(projectId) }
  if (tickets?.some(item => item.id === ticket)) {
    try {
      const next = await snapshot(projectId)
      if (!next.user || next.tickets.some(item => item.id === ticket)) return { snapshot: next }
    } catch (error) {
      if (![403,404].includes(error.status)) throw error
    }
  }
  let destination
  try {
    destination = await get("/tickets/" + encodeURIComponent(ticket) + "/location")
  } catch (error) {
    if (error.status === 401 && !actor) return { snapshot: await session() }
    throw error
  }
  if (destination.id !== ticket) throw Object.assign(new Error(), { status: 404 })
  return { snapshot: await snapshot(destination.projectId), destination }
}
