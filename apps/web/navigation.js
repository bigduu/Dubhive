import { h } from "./ui.js"
import { cancelDrag } from "./dnd.js"
import { ticketUrl } from "./workspace-context.js"
import { localView, pages, routeProject, pageReady, resolveView } from "./pages.js"
import { pageUrl, triageFilter } from "./page-state.js"
import { detail } from "./ticket-actions.js"

export function navigation(state, { page, modal, context, reset, refresh, display, menu, toast,
  guardEditor, busyEditing, closeModal, reading }) {
  function visit(url, position = {}) {
    if (url.href === location.href) return
    savePosition()
    history.pushState(position, "", url)
  }

  function chooseProject(id, push = false) {
    state.projectId = id
    const url = pageUrl(location.href,state,push)
    if (push) visit(url)
    else if (url.href !== location.href) history.replaceState(history.state, "", url)
  }

  // Selecting a result changes the scope of its detail only. The workspace list,
  // filters and private drafts stay mounted in the same navigation context.
  function selectInHub(id, key, value, {refresh:reload = true, privateMode = false} = {}) {
    if (key !== pages[state.tab].detail || state.saving || guardEditor()) return
    if (id && !state.board.projects.some(p => p.id === id)) return
    closeModal()
    const url = new URL(location.href)
    url.search = new URLSearchParams({view:state.tab})
    if (id) url.searchParams.set("project",id)
    if (privateMode && key === "doc" && !id) url.searchParams.set("private","1")
    if (value) url.searchParams.set(key,value)
    visit(url, {fromResource:true})
    return loadHub(id, reload)
  }

  function loadHub(id, reload = true) {
    closeModal()
    menu(false)
    state.projectId = id
    if (state.projectId !== state.board.projectId || !state.board[state.tab]) {
      page.replaceChildren(h("div","loader","正在读取…"))
    }
    if (reload) return refresh(true)
  }

  async function activate(id, view = "overview", push = true) {
    if (state.saving || guardEditor()) return
    if (id === state.projectId) return navigate(view, push)
    state.tab = view
    chooseProject(id, push)
    reset(view, state.board?.user)
    await refresh()
  }

  function savePosition() {
    history.replaceState({ ...history.state, scrollTop: page.scrollTop,
      laneScroll: page.querySelector(".lanes")?.scrollLeft }, "")
  }

  // A workspace index can point into any authorized project. A lightweight
  // index alone never supplies permissions or actions for the ticket editor.
  async function ticketContext(id, view) {
    const actor = state.board.user.id
    if (state.board.projectId !== id) await activate(id, view)
    if (state.board?.view && state.tab === view) await refresh(true, { full:true })
    return state.tab === view && state.board?.user?.id === actor && state.board.projectId === id && !state.board.view
  }

  async function openTicket(row, target = "board", event) {
    if (state.saving || guardEditor()) return
    if (event?.metaKey || event?.ctrlKey) {
      window.open(ticketUrl(row), "_blank", "noopener")
      return
    }
    const preview = state.board.preferences.ticketOpen === "preview"
    if (event && !row.notice && (event.preview || Boolean(event.shiftKey) !== preview)) {
      const source = state.tab
      const origin = state.board.projectId
      const list = !localView(state.tab) && !pages[state.tab].hub && !pages[state.tab].library
      const fallback = row.projectId === null && target === "board" ? "issues" : target
      if (!await ticketContext(row.projectId, origin === row.projectId || list ? source : fallback)) return
      if (list && origin !== row.projectId) {
        const actor = state.board.user.id
        modal.addEventListener("close", () => {
          if (!modal.open && !state.saving && state.board?.user?.id === actor && state.tab === source && state.projectId === row.projectId)
            activate(origin, source, false)
        }, {once:true})
      }
      menu(false)
      return detail(context(), row.id)
    }
    state.ticketId = row.id
    const url = ticketUrl(row)
    if (row.notice) url.searchParams.set(row.notice.target, row.notice.targetId)
    visit(url, { fromWork: true })
    await activate(row.projectId, "ticket", false)
  }

  function goBack() {
    if (history.state?.fromWork) history.back()
    else navigate(state.projectId ? "board" : "issues")
  }

  window.addEventListener("popstate", async () => {
    if (!state.board?.user) return
    if (state.saving || busyEditing()) { chooseProject(state.projectId); return }
    const params = new URL(location.href).searchParams
    const position = history.state
    state.ticketId = params.get("ticket")
    const key = resolveView(params)
    if (state.board.user.guest && !pages[key].guest) return navigate("projects")
    if (key === "triage") state.filters.triageScope = triageFilter(params)
    if (key === "ticket") {
      closeModal()
      state.tab = key
      await refresh(true)
    } else if (pages[key].detail) {
      state.tab = key
      await loadHub(params.get("project"))
    } else await activate(routeProject(key, params.get("project")), key, false)
    if (position?.scrollTop) page.scrollTop = position.scrollTop
    const grid = page.querySelector(".lanes")
    if (grid && position?.laneScroll) grid.scrollLeft = position.laneScroll
  })

  const openReview = (row, event) => openTicket(row, "inbox", event)

  async function triageProject(row) {
    if (!await ticketContext(row.projectId, "triage")) return
    if (!row.id) return state.board.permissions.includes("manage") && { ctx: context() }
    const ticket = state.board.tickets.find(t => t.id === row.id)
    if (!ticket?.needsTriage || ticket.version !== row.version) {
      toast("工单已更新，请核对后再分配。")
      return
    }
    return { ctx: context(), ticket }
  }

  function navigate(name, push = true) {
    if (state.saving || guardEditor()) return
    if (state.board.user.guest && !pages[name].guest) return
    cancelDrag()
    menu(false)
    closeModal()
    // Triage filters a workspace index. Only opening a scoped action needs
    // the project's snapshot, never switching the queue or its filter.
    const target = state.tab === "triage" && name === state.tab ? state.projectId : routeProject(name,state.projectId)
    state.tab = name
    if (pages[state.tab].detail) return selectInHub(null,pages[state.tab].detail,null)
    if (target !== state.projectId && !state.board.user.guest) return activate(target, name, push)
    chooseProject(target, push)
    if (pages[state.tab].agent && new URL(location.href).searchParams.has("agent")) return refresh(true)
    if (reading() || pages[state.tab].hub || !pageReady(state.tab,state.board) || state.board.projectId !== state.projectId ||
        (state.tab === "ticket" && !state.board.tickets.some(t => t.id === state.ticketId))) return refresh(true)
    display()
    page.scrollTo(0, 0)
  }

  function openResource(view,key,id) {
    if (state.saving || guardEditor()) return
    const url = new URL(location.href)
    url.search = new URLSearchParams({ project:state.projectId, view, [key]:id })
    visit(url, { fromResource:true })
    navigate(view, false)
  }

  function relocateTicket(destination) {
    if (state.tab !== "ticket" || state.ticketId !== destination.id) return
    chooseProject(destination.projectId)
  }


  return { chooseProject, visit, navigate, activate, selectInHub, openResource, relocateTicket,
    openReview, openTicket, triageProject, goBack }
}
