import { sameAuthority } from "./page-state.js"
import { loadSnapshot } from "./data.js"
import { pages, pageParams } from "./pages.js"

function signature(data) {
  return JSON.stringify(data, (key, value) => key === "progress" ? undefined : key === "lastSeenAt" ? String(value).slice(0, 16) : value)
}

// A change of grants takes priority over keeping an inline edit or menu open.
export function snapshotChange(board, next, force, busy) {
  const role = !!board?.user && !sameAuthority(board,next)
  const grants = !board?.user || role || signature(board.projectActions) !== signature(next.projectActions)
  if (!force && !grants && busy()) return null
  for (const ticket of next.tickets ?? []) Object.assign(ticket, next.ticketActions?.[ticket.id])
  next.calendarDay = new Date().toDateString()
  return { role, changed:force || grants || signature(next) !== signature(board) }
}

// A save awaiting a superseded read must follow the newer request. Only the
// latest request may update the view or schedule another poll.
export function pageRefresh(state, { loading, received, failed, polling, fullView }, load = loadSnapshot) {
  let active, timer
  function stopRead() {
    clearTimeout(timer)
    active?.controller.abort()
    active = null
  }
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(refresh, 2200)
  }
  function refresh(force = false, { full = fullView() } = {}) {
    if (state.saving) return
    stopRead()
    const request = { controller:new AbortController() }
    active = request
    request.done = read(request,force,full)
    return request.done
  }
  async function read(request,force,full) {
    const { tab:view, board, projectId, ticketId } = state
    const actor = board?.user ?? state.navigatingUser
    if (!board) loading()
    try {
      const url = new URLSearchParams(globalThis.location?.search)
      const result = await load({
        actor, tickets:board?.tickets, projectId, ticket:view === "ticket" && ticketId, full,
        discover:pages[view].library || pages[view].detail, page:params => pageParams(view,params,url),
      }, request.controller.signal)
      if (active !== request) return active?.done
      return received(result,actor,force)
    } catch (error) {
      if (active !== request) return active?.done
      return failed(error)
    } finally {
      if (active === request) {
        active = null
        if (polling()) schedule()
      }
    }
  }
  return { refresh, stopRead, schedule, reading:()=>!!active }
}
