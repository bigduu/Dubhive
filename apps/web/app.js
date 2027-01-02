import { contextRoot } from "./workspace-context.js"
import { api, editorReads, SessionChanged } from "./data.js"
import { applyPreferences, followSystem, preferenceCommand, shortcutAction } from "./preferences.js"
import { renderLogin, readAccountLink } from "./account.js"
import { button, h, icon } from "./ui.js"
import { message } from "./form-kit.js"
import { createDialogs } from "./dialog.js"
import { pageState, resetPage, pageTarget } from "./page-state.js"
import { pageRefresh, snapshotChange } from "./page-refresh.js"
import { pageCommands } from "./page-commands.js"
import { renderPage } from "./page-frame.js"
import { navigation } from "./navigation.js"
import { pages, localView, pageReady } from "./pages.js"
import { findWork } from "./shell.js"
import { disconnect, subscribe, updateFeeds } from "./live.js"
import { isDragging, cancelDrag } from "./dnd.js"
import { workflowLibrary } from "./workflows.js"
import { configureAgent } from "./settings.js"
import { triageKey } from "./triage.js"
import { projectForm } from "./project-form.js"
import { workspaceTicket } from "./ticket-entry.js"
import { automationEditor } from "./automations.js"
import { showWorkspaceAgent } from "./library.js"
import { libraryCreate, libraryOpen, pluginAgent } from "./library-actions.js"

const $ = selector => document.querySelector(selector)
const modal = $("#modal")
const session = $("#session")
const shell = $("#shell")
const page = $("#page")
const state = pageState(new URL(location.href).searchParams)
let toastTimer
const dialogs = createDialogs(modal, { context, mutate:(...args)=>commands.mutate(...args),
  blocked:guardEditor, saving:()=>state.saving })
const { closeModal, watchDialog } = dialogs
const reads = pageRefresh(state, {
  loading:()=>session.replaceChildren(h("div", "loader", icon("logo"), "正在打开工作空间…")),
  polling:()=>state.board?.user || !session.querySelector("form"),
  fullView:()=>modal.open && !state.board?.view, received, failed,
})
const { refresh } = reads
const routes = navigation(state, { page, modal, context, reset, refresh, display, menu, toast,
  guardEditor, busyEditing, closeModal, reading:reads.reading })
const { chooseProject, navigate, activate, openTicket, selectInHub, relocateTicket } = routes
const commands = pageCommands(state, { dialogs, context, reset, chooseProject, openTicket, toast, page, reads })

const narrow = matchMedia("(max-width: 1099px)")
const compact = matchMedia("(max-width: 620px)")
const smallProject = matchMedia("(max-width: 799px)")
smallProject.onchange = () => { if (!busyEditing()) display() }
applyPreferences({ theme:"dark", density:"standard" })
followSystem(() => state.board?.preferences, () => { if (!busyEditing()) display() })
async function preference(key, value, button) {
  if (state.saving || guardEditor()) return
  const id = button.id
  await commands.mutate(preferenceCommand(state.board,key,value), $("#toast"), button)
  if (id) document.getElementById(id)?.focus({preventScroll:true})
}
// The dock can change appearance while a new editor is opening. Only lock
// this control, and never run the modal submission/close lifecycle here.
async function toggleTheme(event) {
  if (state.saving || guardEditor()) return
  const button = event.currentTarget
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"
  const {path,data} = preferenceCommand(state.board,"theme",theme)
  button.disabled = true
  try {
    await api(path,data)
  } catch (error) {
    if (state.board?.user?.id === data.userId) toast(error.status ? error.message : "主题未保存，请重试。")
  } finally {
    if (state.board?.user?.id === data.userId) await refresh()
    button.disabled = false
  }
}

function toast(text, action) {
  message($("#toast"), text)
  if (action) $("#toast").append(action)
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => message($("#toast")), 4200)
}

function reset(nextTab = "projects", user = null) {
  disconnect()
  cancelDrag()
  closeModal()
  menu(false)
  resetPage(state,nextTab,user)
  shell.hidden = true
  $("main > .properties")?.remove()
  for (const element of [session, $("#dock"), $("#statusline"), $("#rail"), $("#topbar"), page]) element.replaceChildren()
  message($("#network"))
  message($("#toast"))
  document.title = "Dubhive · 枢巢"
}

function login(setup, link, existing) {
  renderLogin(session,{setup,link,existing,localSetupRequired:state.board?.localSetupRequired,mutate:commands.mutate})
}

function menu(show) {
  const open = show && narrow.matches
  shell.classList.toggle("opened", open)
  if (show) shell.classList.remove("collapsed")
  $("#shade").hidden = !open
  $("#rail").inert = narrow.matches ? !open : shell.classList.contains("collapsed")
  $("#dock").inert = compact.matches && !open
  $("main").inert = $("#statusline").inert = open
  $("#hamburger")?.setAttribute("aria-expanded", String(!$("#rail").inert))
}
function toggleMenu() {
  if (narrow.matches) {
    menu(!shell.classList.contains("opened"))
    if (!$("#rail").inert) ($("#rail button") ?? $("#dock [aria-current]"))?.focus()
  } else {
    shell.classList.toggle("collapsed")
    menu(false)
  }
}
$("#shade").onclick = () => menu(false)
narrow.onchange = compact.onchange = () => menu(false)
document.addEventListener("keydown", event => {
  if (!state.board?.user || modal.open || state.saving) return
  if (state.tab === "triage" && !shell.classList.contains("opened")) triageKey(event, page)
  if (event.key === "Escape" && shell.classList.contains("opened")) {
    menu(false)
    $("#hamburger").focus()
  }
  const key = shortcutAction(event,state.board)
  if (!key) return
  event.preventDefault()
  if (key === "search") { menu(false); findWork(context()) }
  if (key === "compose" && !state.board.user.guest) newTicket()
  if (key === "rail") toggleMenu()
  if (key === "panel") $("#properties-toggle")?.click()
  if (key === "preferences") navigate("preferences")
})

function newProject() {
  menu(false)
  projectForm(context(), true)
}

function newTicket() {
  if (state.saving || guardEditor()) return
  menu(false)
  const scope = state.tab === "triage" && state.filters.triageScope?.project
  const target = localView(state.tab) ? state.projectId : scope && scope !== "without" ? scope : null
  workspaceTicket(context(), target)
}

function busyEditing() {
  return !!document.querySelector("[data-project-editing]")
}

function guardEditor() {
  if (!busyEditing()) return false
  toast("请先保存或取消当前编辑。")
  return true
}

async function openAutomation(destination,id,preset) {
  const actor = state.board.user.id
  await activate(destination,"automations")
  if (state.tab==="automations" && state.board?.user?.id===actor && state.board.projectId===destination)
    automationEditor(context(),id,preset)
}

function context() {
  const { board, tab, filters, ticketId } = state
  return { board, tab, api, currentTicket: tab === "ticket" ? ticketId : null, can: name => board.permissions.includes(name),
    ...routes, ...commands.forPage(board), ...editorReads(board?.user?.id, () => state.board?.user?.id),
    closeModal, openAutomation, redraw:display, toast,
    filters, newProject, newTicket, menu, toggleMenu, refresh, preference, toggleTheme, busyEditing, guardEditor,
    libraryCreate: (kind,item,focus) => libraryCreate(context(),kind,item,focus),
    pluginAgent: (deviceId,plugin) => !dialogs.current && pluginAgent(context(),board.user.id,deviceId,plugin),
    libraryOpen: item => libraryOpen(context(),item,context),
    openDocument: doc => {
      if (guardEditor()) return
      state.tab="documents"
      return selectInHub(doc.projectId,"doc",doc.id,{privateMode:doc.private})
    },
    workspaceAgent: id => showWorkspaceAgent(context(),id),
    newAgent: (after, proposal) => configureAgent(context(), typeof after === "function" ? after : null, proposal),
    createTicketForAgent: botId => workspaceTicket(context(), board.projectId, { botId }),
    openChat: botId => { filters.chatBotId = botId; navigate("chat") },
  }
}

function display() {
  const { board, projectId } = state
  if (!board?.user || !pageReady(state.tab,board)) return
  applyPreferences(board.preferences)
  const { tab, project, ticket, missing } = pageTarget(state)
  state.tab = tab
  if (missing) toast("未找到该工单。")
  if (!pageReady(tab,board)) return refresh(true)
  if (!state.libraryProject) chooseProject(projectId)
  renderPage(context(), { project, ticket, shell, page, small:smallProject.matches, compact:compact.matches })
  if (!board.user.guest && ticket?.unread && document.visibilityState==="visible") markRead(ticket)
}

const reading = new Set()
function markRead(ticket) {
  const noticeCursor = state.board.noticeCursors?.[ticket.id]
  const key = [state.board.user.id,state.projectId,ticket.id,ticket.version,noticeCursor].join("/")
  if (reading.has(key)) return
  reading.add(key)
  api(contextRoot(state.projectId)+"/tickets/"+encodeURIComponent(ticket.id)+"/read",{version:ticket.version,noticeCursor})
    .catch(()=>toast("暂时无法更新阅读状态。"))
    .finally(()=>reading.delete(key))
}
document.addEventListener("visibilitychange",()=>{
  if (document.visibilityState==="visible" && state.tab==="ticket") {
    const item=state.board?.tickets?.find(t=>t.id===state.ticketId)
    if (item?.unread && !state.board.user.guest) markRead(item)
  }
})

function showLogin(next,actor,link) {
  if (next.user && !link) return false
  applyPreferences({ theme:"dark", density:"standard" })
  const expired = actor && !next.user
  const destination = state.tab
  reset()
  if (expired || next.setup) chooseProject(null)
  else state.tab = destination
  state.board = link && next.user ? { user: null } : next
  login(next.setup, link, next.user)
  if (expired) toast("登录已失效，请重新登录。")
  return true
}

function received({snapshot:next, destination}, actor, force) {
  if (showLogin(next,actor,readAccountLink())) return
  if (destination) {
    if (state.tab !== "ticket" || state.ticketId !== destination.id) return
    relocateTicket(destination)
  }
  if (next.user.guest) {
    state.libraryProject = null
    if (!pages[state.tab].guest || (!state.board?.user && state.tab === "projects") || (!next.projectId && pages[state.tab].section !== "preferences")) {
      state.tab = next.projectId ? "overview" : "projects"
      chooseProject(next.projectId)
    }
  }
  const change = snapshotChange(state.board,next,force,interactionActive)
  if (!change) return
  if (change.role) {
    closeModal()
    cancelDrag()
  }
  state.board = next
  state.navigatingUser = null
  subscribe(() => state.board, refresh)
  updateFeeds(state.board)
  message($("#network"))
  if (!change.changed) return
  if (state.projectId !== state.board.projectId) chooseProject(state.board.projectId)
  menu(shell.classList.contains("opened"))
  shell.hidden = false
  session.replaceChildren()
  watchDialog()
  display()
  if (state.libraryProject) {
    const open = state.libraryProject === state.board.projectId && state.tab === "overview"
    state.libraryProject = null
    if (open) {
      chooseProject(state.projectId)
      workflowLibrary(context())
    }
  }
}

function interactionActive() {
  return busyEditing() || isDragging() || $(".ticket-menu .pop-body:not([hidden]), .properties .pop-body:not([hidden]), .project-tile.dragging, .project-pop:popover-open, .issue-side .triage-picker-menu:popover-open, .triage-heading .triage-picker-menu:popover-open, .view-pop .pop-body:not([hidden]), .resizing")
}

function failed(error) {
  if (error instanceof SessionChanged) {
    reset()
    chooseProject(null)
    return refresh()
  }
  if (state.tab === "ticket" && [400,403,404].includes(error.status)) {
    reset()
    chooseProject(null)
    toast("工单不存在或你没有查看权限。")
    return refresh()
  }
  if (error.status === 401 || ((state.projectId || state.board?.user || pages[state.tab].admin) && [403, 404].includes(error.status))) {
    const destination = state.tab
    reset()
    if (error.status !== 401 && pages[destination].detail) state.tab = destination
    chooseProject(null)
    toast(pages[destination].admin && error.status === 403 ? "此页面仅工作空间管理员可用。" : "登录或项目权限已变化，已清除原项目内容。")
    if (error.status !== 401) return refresh()
    login(false)
    return
  }
  const notice = "无法连接服务，稍后将自动重试。"
  if (state.board?.user) message($("#network"), notice)
  else session.replaceChildren(h("div", "loader", notice, button("重试", "refresh", refresh)))
}

window.addEventListener("hashchange", () => {
  if (/^#(invite|reset)=/.test(location.hash)) refresh()
})
refresh()
