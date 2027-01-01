import { contextRoot, contextParams } from "./workspace-context.js"
import { applyPreferences, followSystem, preferenceCommand, preferencePage, settingsPages, shortcutAction } from "./preferences.js"
import { accountForm, readAccountLink } from "./account.js"
import { button, h, hint, icon, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"
import { activity, directory, inbox, overview, properties, chatPanel } from "./projects.js"
import { projectForm } from "./onboarding.js"
import { libraryPage, showWorkspaceAgent } from "./library.js"
import { libraryCreate, libraryOpen } from "./library-actions.js"
import { libraryTabs, navigation, workspace, workList, renderShell, findWork } from "./shell.js"
import { notificationPage } from "./notifications.js"
import { workspaceTicket } from "./ticket-entry.js"
import { documentsPage } from "./workspace-documents.js"
import { chatPage, personalPage } from "./chat.js"
import { repositoryList } from "./repositories.js"
import { statisticsPage } from "./statistics.js"
import { connectionsPage, usagePage } from "./connections.js"
import { squadPage } from "./collaboration.js"
import { automationPage, automationEditor } from "./automations.js"
import { renderWork, detail } from "./work.js"
import { triageList, triageKey } from "./triage.js"
import { ticketHeader, ticketPage, ticketProperties, ticketUrl, issueCode } from "./ticket.js"
import { disconnect, subscribe, updateFeeds, agents } from "./live.js"
import { isDragging, cancelDrag } from "./dnd.js"
import { editColumns, workflow } from "./columns.js"
import { workspaceWorkflows, workflowLibrary } from "./workflows.js"
import { configureAgent, renderSettings } from "./settings.js"
import { allViews, isCollection, viewState } from "./saved-views.js"
import { ticketModes, shape } from "./view-model.js"

const $ = selector => document.querySelector(selector)
const modal = $("#modal")
const session = $("#session")
const shell = $("#shell")
const page = $("#page")
const tabs = {
  overview: ["概览", "dashboard"], board: ["工单", "board"], activity: ["动态", "history"], goals: ["目标", "target"], bots: ["智能体", "bot"],
  chat: ["项目对话", "chat"],
  automations: ["自动化", "clock"], usage: ["运行统计","pulse"], repositories: ["Git 仓库","git"], connections: ["项目连接","workflow"],
  skills: ["Skill", "skill"], knowledge: ["知识库", "book"], devices: ["执行设备", "device"], cli: ["Client CLI", "terminal"], access: ["项目权限", "lock"],
}
let board, edit, timer, toastTimer
let projectId = new URL(location.href).searchParams.get("project")
const narrow = matchMedia("(max-width: 1099px)")
const compact = matchMedia("(max-width: 620px)")
const smallProject = matchMedia("(max-width: 799px)")
smallProject.onchange = () => { if (!busyEditing()) display() }
applyPreferences({ theme:"dark", density:"standard" })
followSystem(() => board?.preferences, () => { if (!busyEditing()) display() })
async function preference(key, value, button) {
  if (saving || guardEditor()) return
  const id = button.id
  await mutate(preferenceCommand(board,key,value), $("#toast"), button)
  if (id) document.getElementById(id)?.focus({preventScroll:true})
}
// The dock can change appearance while a new editor is opening. Only lock
// this control, and never run the modal submission/close lifecycle here.
async function toggleTheme(event) {
  if (saving || guardEditor()) return
  const button = event.currentTarget
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"
  const {path,data} = preferenceCommand(board,"theme",theme)
  button.disabled = true
  try {
    await api(path,data)
  } catch (error) {
    if (board?.user?.id === data.userId) toast(error.status ? error.message : "主题未保存，请重试。")
  } finally {
    if (board?.user?.id === data.userId) await refresh()
    button.disabled = false
  }
}
function resolveView(params) {
  const view = params.get("view")
  if (!params.has("project") && view === "knowledge") return "documents"
  if (!params.has("project") && view === "chat") return "personal"
  return view
}
const requested = resolveView(new URL(location.href).searchParams)
let libraryProject = requested === "workflows" ? projectId : null
let tab = libraryProject ? "overview" : Object.hasOwn(workspace, requested) || Object.hasOwn(tabs, requested) ? requested : projectId ? "overview" : "projects"
const needsLibrary = key => Object.hasOwn(libraryTabs,key) || key==="teams" || key==="personal" || key==="squads"
const hubKey = view => view === "personal" ? "chat" : view === "documents" ? "doc" : null
const localView = key => key === "ticket" || Object.hasOwn(tabs, key)
let ticketId = new URL(location.href).searchParams.get("ticket")
// Only project pages and explicit resource selections can carry a project.
const routeProject = (key, id) => localView(key) || hubKey(key) ? id : null
if (ticketId) tab = "ticket"
projectId = routeProject(tab, projectId)
function triageFilter(params) {
  return { deferred: params.get("queue") === "deferred", project: params.get("project") || (params.get("scope") === "workspace" ? "without" : "") }
}
let filters = tab === "triage" ? { triageScope:triageFilter(new URL(location.href).searchParams) } : {}
let activeRead = null, saving = false

function message(target, text = "") {
  target.hidden = !text
  target.textContent = text
}
function toast(text, action) {
  message($("#toast"), text)
  if (action) $("#toast").append(action)
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => message($("#toast")), 4200)
}

async function api(path, data) {
  const response = await fetch("/api" + path, {
    method: data ? "POST" : "GET", body: data && JSON.stringify(data),
    headers: data && { "Content-Type": "application/json" },
    keepalive: ["/account/ticket-drafts","/account/agent-drafts","/account/preferences"].includes(path), signal: AbortSignal.timeout(12000), cache: "no-store",
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error || "服务暂时无法处理，请稍后重试。"), { status: response.status })
  }
  return result
}

function closeModal() {
  if (saving) return
  edit?.dispose?.()
  modal.close()
  modal.replaceChildren()
  edit = null
}
function cancelDialog() {
  if (!saving) (edit?.onCancel ?? closeModal)()
}
modal.oncancel = event => { event.preventDefault(); cancelDialog() }

function dialog(config) {
  if (saving || guardEditor()) return
  const { title, eyebrow, fields, actions, drawer, wide, watch, onSubmit, init } = config
  const fail = h("p", { className: "error", role: "alert", hidden: true })
  const cancel = button(config.cancelLabel ?? "取消", null, cancelDialog)
  const fieldset = h("fieldset", "",
    h("header", "dialog-head", h("div", "", eyebrow && h("div", "eyebrow", eyebrow),
      h("h2", { id: "modal-title" }, title)), config.expand, tool("关闭", "cross", cancelDialog)),
    h("div", "dialog-body", ...fields),
    h("footer", { className: "dialog-foot", hidden: !actions?.length }, fail,
      h("div", "actions", !drawer && onSubmit && cancel, actions)))
  const form = h("form", {}, fieldset)
  edit?.dispose?.()
  edit = { ...config, key: watch && JSON.stringify(watch(board)), fail, fieldset }
  modal.className = [drawer ? "drawer" : wide ? "wide" : "", config.className].filter(Boolean).join(" ")
  modal.replaceChildren(form)
  form.onsubmit = event => {
    event.preventDefault()
    if (!onSubmit || saving || edit.stale) return
    message(fail)
    try {
      const result = onSubmit(new FormData(form), event.submitter?.value, form)
      if (result) mutate(result, fail, fieldset)
    } catch (error) {
      message(fail, error.message)
    }
  }
  init?.(form)
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  const first = drawer ? ".dialog-head button" : '[role=combobox], input:not([type="checkbox"],[type="hidden"]), textarea, select:not([hidden])'
  form.querySelector(first)?.focus({ preventScroll: true })
}

function watchDialog() {
  if (!edit?.watch || edit.stale) return
  if (JSON.stringify(edit.watch(board)) === edit.key) return edit.sync?.(context(), edit.fieldset)
  if (edit.live) return edit.live(context())
  edit.stale = true
  for (const control of modal.querySelectorAll('[type="submit"], select, input[type=checkbox]')) control.disabled = true
  message(edit.fail, "这项内容已更新。请保留需要的草稿，关闭后重新打开再操作。")
}

function visit(url, state = {}) {
  if (url.href === location.href) return
  savePosition()
  history.pushState(state, "", url)
}

function chooseProject(id, push = false) {
  projectId = id
  const url = new URL(location.href)
  const previous = url.searchParams.get("view") || "projects"
  const hub = hubKey(tab)
  const scopedHub = hub && previous === tab && url.searchParams.get("project") === id
  const mine = tab==="documents" && url.searchParams.get("private")==="1"
  if (!mine) url.searchParams.delete("private")
  if (!(hub === "chat" && scopedHub) && (tab !== "chat" || url.searchParams.get("project") !== id)) url.searchParams.delete("chat")
  const workspaceAgent = ["agents","myAgents"].includes(tab) && previous === tab && !push
  if (!workspaceAgent && (tab !== "bots" || url.searchParams.get("project") !== id)) url.searchParams.delete("agent")
  if (!mine && !(hub === "doc" && scopedHub) && (tab !== "knowledge" || url.searchParams.get("project") !== id)) url.searchParams.delete("doc")
  if (tab !== "devices" || url.searchParams.get("project") !== id) url.searchParams.delete("device")
  if (tab !== "skills" || url.searchParams.get("project") !== id) {
    url.searchParams.delete("skill")
    url.searchParams.delete("revision")
  }
  if (!isCollection(tab) || previous !== tab || (tab === "board" && url.searchParams.get("project") !== id)) {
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
  else if (id && (Object.hasOwn(tabs, tab) || scopedHub)) url.searchParams.set("project", id)
  else url.searchParams.delete("project")
  if (tab === "projects") url.searchParams.delete("view")
  else url.searchParams.set("view", tab)
  if (push) visit(url)
  else if (url.href !== location.href) history.replaceState(history.state, "", url)
}
function reset(nextTab = "projects") {
  disconnect()
  cancelDrag()
  closeModal()
  menu(false)
  board = null
  tab = nextTab
  filters = {}
  shell.hidden = true
  $("main > .properties")?.remove()
  for (const element of [session, $("#dock"), $("#statusline"), $("#rail"), $("#topbar"), page]) element.replaceChildren()
  message($("#network"))
  message($("#toast"))
  document.title = "Dubhive · 枢巢"
}

async function mutate(command, error, fields) {
  if (saving) return
  const { path, data, success, after } = command
  const scoped = path.startsWith("/") ? path : contextRoot(projectId) + "/" + path
  const auth = ["/logout", "/login", "/setup", "/invitations/accept", "/account/reset", "/account/revoke"].includes(path)
  clearTimeout(timer)
  activeRead = null
  saving = true
  fields.disabled = true
  message(error)
  let result
  try {
    result = await api(scoped, data)
  } catch (cause) {
    message(error, cause.status ? cause.message : "没有收到服务回执。请核对操作结果后重试。")
    saving = false
    fields.disabled = false
    if (cause.status === 401 && board?.user) {
      reset()
      chooseProject(null)
    }
    if (board?.user || !board) await refresh()
    return
  }
  if (command.clearDraft) await command.clearDraft()
  saving = false
  fields.disabled = false
  closeModal()
  if (auth || path === "/projects") {
    const destination = tab
    reset()
    if (path === "/login") {
      // Resolve a bookmarked project under the new session's actual permissions.
      tab = destination
      if (tab === "triage") filters.triageScope = triageFilter(new URL(location.href).searchParams)
      chooseProject(projectId)
    } else {
      if (!auth) tab = "overview"
      chooseProject(auth ? null : result.id, !auth)
    }
  }
  if (success) toast(success)
  const project = projectId
  const owner = board?.user?.id
  // A successful write closes the dialog before the next snapshot arrives.
  // Don't let another editor capture controls from the superseded snapshot.
  page.inert = true
  try {
    after?.(result)
    await refresh()
  } finally {
    page.inert = false
  }
  if (board?.user && owner === board.user.id && project === projectId && !edit) {
    command.reopen?.(context())
    if (command.createdTicket && !edit && board.workIndex.some(row => row.id === result.id)) {
      toast(success, button("查看工单", null, () => {
        const row = board?.user.id === owner && board.workIndex.find(row => row.id === result.id)
        if (!row) return toast("工单不存在或你没有查看权限。")
        message($("#toast"))
        openTicket(row)
      }, "toast-link"))
    }
  }
}

function brand() {
  return h("div", "brand", icon("logo"), h("strong", "", "Dubhive"), h("span", "", "枢巢"))
}

function login(setup, link, existing) {
  const form = accountForm({ setup, link, existing, localSetupRequired: board?.localSetupRequired, mutate })
  session.replaceChildren(h("div", "login-layout",
    h("div", "login-cover", brand(), h("div", "cover-art", icon("hive")),
      h("div", "cover-copy", h("h2", "", "和团队、智能体一起工作。"),
        h("p", "", "从一张工单开始，分配任务、跟进进度、验收交付。"))),
    h("div", "login-side", form)))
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
  if (!board?.user || modal.open || saving) return
  if (tab === "triage" && !shell.classList.contains("opened")) triageKey(event, page)
  if (event.key === "Escape" && shell.classList.contains("opened")) {
    menu(false)
    $("#hamburger").focus()
  }
  const key = shortcutAction(event,board)
  if (!key) return
  event.preventDefault()
  if (key === "search") { menu(false); findWork(context()) }
  if (key === "compose" && !board.user.guest) newTicket()
  if (key === "rail") toggleMenu()
  if (key === "panel") $("#properties-toggle")?.click()
  if (key === "preferences") navigate("preferences")
})

function newProject() {
  menu(false)
  projectForm(context(), true)
}

function newTicket() {
  if (saving || guardEditor()) return
  menu(false)
  const scope = tab === "triage" && filters.triageScope?.project
  const target = localView(tab) ? projectId : scope && scope !== "without" ? scope : null
  workspaceTicket(context(), target)
}

// Selecting a result changes the scope of its detail only. The workspace list,
// filters and private drafts stay mounted in the same navigation context.
function selectInHub(id, key, value, {refresh:reload = true, privateMode = false} = {}) {
  if (key !== hubKey(tab) || saving || guardEditor()) return
  if (id && !board.projects.some(p => p.id === id)) return
  closeModal()
  const url = new URL(location.href)
  url.search = new URLSearchParams({view:tab})
  if (id) url.searchParams.set("project",id)
  if (privateMode && key === "doc" && !id) url.searchParams.set("private","1")
  if (value) url.searchParams.set(key,value)
  visit(url, {fromResource:true})
  return loadHub(id, reload)
}

function loadHub(id, reload = true) {
  closeModal()
  menu(false)
  projectId = id
  if (projectId !== board.projectId || !board[tab]) {
    page.replaceChildren(h("div","loader","正在读取…"))
  }
  if (reload) return refresh(true)
}

async function activate(id, view = "overview", push = true) {
  if (saving || guardEditor()) return
  if (id === projectId) return navigate(view, push)
  const { collections, expanded, openSaved, triageScope, notices, library, agentHistory } = filters
  tab = view
  chooseProject(id, push)
  reset(view)
  filters = { collections, expanded, openSaved, triageScope, notices, library, agentHistory }
  await refresh()
}

function savePosition() {
  history.replaceState({ ...history.state, scrollTop: page.scrollTop,
    laneScroll: page.querySelector(".lanes")?.scrollLeft }, "")
}

async function openTicket(row, target = "board", event) {
  if (saving || guardEditor()) return
  if (event?.metaKey || event?.ctrlKey) {
    window.open(ticketUrl(row), "_blank", "noopener")
    return
  }
  const preview = board.preferences.ticketOpen === "preview"
  if (event && !row.notice && (event.preview || Boolean(event.shiftKey) !== preview)) {
    const source = tab
    const origin = board.projectId
    if (origin !== row.projectId) {
      const list = !localView(tab) && !hubKey(tab) && !needsLibrary(tab) && tab !== "rules"
      await activate(row.projectId, list ? source : row.projectId === null && target === "board" ? "issues" : target)
      if (list && tab === source && board?.projectId === row.projectId) {
        const actor = board.user.id
        modal.addEventListener("close", () => {
          if (!modal.open && !saving && board?.user?.id === actor && tab === source && projectId === row.projectId)
            activate(origin, source, false)
        }, {once:true})
      }
    }
    if (board?.projectId !== row.projectId) return
    menu(false)
    return detail(context(), row.id)
  }
  ticketId = row.id
  const url = ticketUrl(row)
  if (row.notice) url.searchParams.set(row.notice.target, row.notice.targetId)
  visit(url, { fromWork: true })
  await activate(row.projectId, "ticket", false)
}

function goBack() {
  if (history.state?.fromWork) history.back()
  else navigate(projectId ? "board" : "issues")
}

window.addEventListener("popstate", async () => {
  if (!board?.user) return
  if (saving || busyEditing()) { chooseProject(projectId); return }
  const params = new URL(location.href).searchParams
  const view = resolveView(params)
  const position = history.state
  ticketId = params.get("ticket")
  const key = ticketId ? "ticket" : localView(view) || Object.hasOwn(workspace, view) ? view : params.get("project") ? "overview" : "projects"
  if (board.user.guest && !guestViews.has(key)) return navigate("projects")
  if (key === "triage") filters.triageScope = triageFilter(params)
  if (key === "ticket") {
    closeModal()
    tab = key
    await refresh(true)
  } else if (hubKey(key)) {
    tab = key
    await loadHub(params.get("project"))
  } else await activate(routeProject(key, params.get("project")), key, false)
  if (position?.scrollTop) page.scrollTop = position.scrollTop
  const grid = page.querySelector(".lanes")
  if (grid && position?.laneScroll) grid.scrollLeft = position.laneScroll
})

const openReview = (row, event) => openTicket(row, "inbox", event)

// The inbox spans projects. Load the target's current membership, permissions
// and workflow bindings without attributing an action to the open project.
async function triageProject(row) {
  const actor = board.user.id
  if (row.projectId !== board.projectId) await activate(row.projectId, "triage")
  if (tab !== "triage" || actor !== board?.user?.id || board.projectId !== row.projectId) return
  if (!row.id) return board.permissions.includes("manage") && { ctx: context() }
  const ticket = board.tickets.find(t => t.id === row.id)
  if (!ticket?.needsTriage || ticket.version !== row.version) {
    toast("工单已更新，请核对后再分配。")
    return
  }
  return { ctx: context(), ticket }
}

function navigate(name, push = true) {
  if (saving || guardEditor()) return
  if (board.user.guest && !guestViews.has(name)) return
  cancelDrag()
  menu(false)
  closeModal()
  // Triage filters a workspace index. Only opening a scoped action needs
  // the project's snapshot, never switching the queue or its filter.
  const target = tab === "triage" && name === tab ? projectId : routeProject(name,projectId)
  tab = name
  if (hubKey(tab)) return selectInHub(null,hubKey(tab),null)
  if (target !== projectId && !board.user.guest) return activate(target, name, push)
  chooseProject(target, push)
  if (["agents","myAgents"].includes(tab) && new URL(location.href).searchParams.has("agent")) return refresh(true)
  if (tab==="rules" || tab==="statistics" || (needsLibrary(tab) && !board.library) || board.projectId !== projectId ||
      (tab === "ticket" && !board.tickets.some(t => t.id === ticketId))) return refresh(true)
  display()
  page.scrollTo(0, 0)
}

function openResource(view,key,id) {
  if (saving || guardEditor()) return
  const url = new URL(location.href)
  url.search = new URLSearchParams({ project:projectId, view, [key]:id })
  visit(url, { fromResource:true })
  navigate(view, false)
}

function busyEditing() {
  return !!document.querySelector("[data-project-editing]")
}

function guardEditor() {
  if (!busyEditing()) return false
  toast("请先保存或取消当前编辑。")
  return true
}

async function scopedSave(command, target = projectId) {
  if (!board?.user || saving) return false
  const previous = projectId
  clearTimeout(timer)
  activeRead = null
  saving = true
  try {
    const data = await api(contextRoot(target) + "/" + command.path, command.data)
    saving = false
    if (command.success) toast(command.success)
    command.after?.(data)
  } catch (cause) {
    saving = false
    if ([401, 403, 404, 409].includes(cause.status)) await refresh()
    else timer = setTimeout(refresh, 2200)
    toast(cause.status ? cause.message : "没有收到服务回执，请核对结果。")
    return false
  }
  await refresh(true)
  return previous === projectId && !!board?.user
}

function relocateTicket(destination) {
  if (tab !== "ticket" || ticketId !== destination.id) return
  chooseProject(destination.projectId)
}

async function openAutomation(destination,id,preset) {
  const actor = board.user.id
  await activate(destination,"automations")
  if (tab==="automations" && board?.user?.id===actor && board.projectId===destination)
    automationEditor(context(),id,preset)
}

function context() {
  return { board, tab, api, currentTicket: tab === "ticket" ? ticketId : null, can: name => board.permissions.includes(name),
    dialog, closeModal, navigate, filters, activate, openAutomation, openReview, openTicket, openResource, redraw: display, toast,
    newProject, newTicket, selectInHub, visit, menu, toggleMenu, refresh, preference, toggleTheme, save: scopedSave, busyEditing, goBack, relocateTicket,
    libraryCreate: (kind,item,focus) => libraryCreate(context(),kind,item,focus),
    libraryOpen: item => libraryOpen(context(),item,context),
    openDocument: doc => {
      if (guardEditor()) return
      tab="documents"
      return selectInHub(doc.projectId,"doc",doc.id,{privateMode:doc.private})
    },
    workspaceAgent: id => showWorkspaceAgent(context(),id),
    newAgent: (after, proposal) => configureAgent(context(), typeof after === "function" ? after : null, proposal),
    createTicketForAgent: botId => workspaceTicket(context(), board.projectId, { botId }),
    openChat: botId => { filters.chatBotId = botId; navigate("chat") },
    submitCommand: mutate,
    projectPeople: async id => (await api("/board?project=" + encodeURIComponent(id))).leadCandidates,
    reorder: async (path, data) => {
      if (saving) throw new Error("请等待当前操作完成。")
      try { await api(contextRoot(projectId) + "/" + path, data) }
      finally { await refresh() }
    } }
}

const guestViews = new Set(["overview","board","activity","goals","ticket","projects",...Object.keys(settingsPages)])

function projectTabs(manage, ctx) {
  const primary = ["overview", "board", "chat"]
  const tabsBar = h("nav", { id: "tabs", "aria-label": "项目导航" })
  const secondary = h("div", "view-choices")
  for (const [key, [label, glyph]] of Object.entries(tabs)) {
    if (ctx.board.user.guest && !guestViews.has(key)) continue
    if (["access","connections","repositories"].includes(key) && !manage) continue
    if (key === "chat" && !ctx.can("dispatch")) continue
    const pin = ctx.board.user.guest || primary.includes(key) || tab === key
    const text = key === "board" ? "工单" + ticketModes[ctx.view?.value.mode ?? "board"] : label
    const el = navigation(text, pin ? null : glyph, () => navigate(key), tab === key)
    el.dataset.tab = key
    if (key === "board" && tab === "board") {
      el.append(icon("chevron"))
      const modes = h("div", "view-choices")
      for (const [value, title] of Object.entries(ticketModes)) {
        const action = navigation("工单"+title, shape(value), () => ctx.view.layout(value), ctx.view.value.mode === value)
        action.value = value
        modes.append(action)
      }
      if (!ctx.board.user.guest) modes.append(toolLink("工作流库", "workflow", () => workflowLibrary(ctx), "board-workflows"))
      if (!ctx.board.user.guest) modes.append(toolLink("自动化", "clock", () => navigate("automations"), "board-automations"))
      if (manage) modes.append(toolLink("自定义列", "display", () => editColumns(ctx), "board-settings"))
      tabsBar.append(popup(el, modes))
    } else (pin ? tabsBar : secondary).append(el)
  }
  if (ctx.board.user.guest) return [tabsBar]
  if (ctx.can("dispatch")) secondary.prepend(toolLink("项目待分配", "triage", () => {
    ctx.filters.triageScope = { project:ctx.board.projectId }
    navigate("triage")
  }, "project-triage"))
  secondary.prepend(toolLink("工作流", "workflow", () => workflow(ctx), "project-workflow"))
  if (manage) secondary.append(toolLink("新建智能体", "bot", () => ctx.newAgent(), "quick-agent"))
  return [tabsBar, popup(tool("更多项目操作", "more", null, "project-more"), secondary, "project-menu")]
}

function toolLink(text, glyph, fn, id) {
  return button(text, glyph, () => { dismiss(); fn() }, "nav-link", id)
}

function projectAside(ctx) {
  if (ctx.tab === "chat") return chatPanel(ctx)
  const pane = properties(ctx)
  if (tab !== "overview") {
    pane.classList.add("sheet")
    pane.prepend(h("header", "side-head", icon("doc"), h("strong", "grow", "概览"),
      button("活动", "pulse", () => navigate("activity"), "quiet"),
      tool("关闭概览", "cross", () => { if (!guardEditor()) { filters.showPanel = false; display() } })))
  }
  return pane
}

function display() {
  if (!board?.user || (tab==="rules" && !board.ruleDirectory) || (tab==="statistics" && !board.statistics) || (needsLibrary(tab) && !board.library) || (hubKey(tab) && !board[tab])) return
  applyPreferences(board.preferences)
  const { projects, permissions } = board
  const manage = permissions.includes("manage")
  if (tab === "teams" && !board.user.admin) tab = "projects"
  if (["access","repositories","connections"].includes(tab) && !manage) tab = "overview"
  if (tab === "chat" && !permissions.includes("dispatch")) tab = "overview"
  const item = projects.find(p => p.id === projectId)
  if (!item && tab !== "ticket" && !Object.hasOwn(workspace, tab)) tab = "projects"
  const ticket = tab === "ticket" && board.tickets.find(t => t.id === ticketId)
  if (tab === "ticket" && !ticket) {
    tab = item ? "board" : "issues"
    chooseProject(projectId)
    toast("未找到该工单。")
  }
  if (!libraryProject) chooseProject(projectId)
  const project = localView(tab) && item
  const guestHome = board.user.guest && tab === "projects"
  const title = project?.name ?? (ticket ? "无项目" : workspace[tab === "created" ? "mine" : tab][0])
  document.title = (ticket ? issueCode(ticket) + " · " + ticket.title : title) + " · Dubhive"
  const focus = document.activeElement
  const lastSearch = $("main input[type=search]")
  const scroll = page.querySelector(".lanes")?.scrollLeft
  const topbar = $("#topbar")
  const panelKey = ticket ? "showTicketPanel" : tab === "chat" ? "showChatPanel" : "showPanel"
  const showPanel = !!(project || ticket) && !smallProject.matches && (filters[panelKey] ?? (tab === "overview" || tab === "chat" || !!ticket))
  const ctx = context()
  if (!guestHome && isCollection(tab)) viewState(ctx)
  dismiss()
  shell.classList.toggle("personal-chat",tab==="personal")
  renderShell(ctx, project)
  const toggle = tool("切换导航", "panel", toggleMenu, "hamburger")
  toggle.setAttribute("aria-expanded", String(!$("#rail").inert))
  toggle.setAttribute("aria-controls", "rail")
  topbar.replaceChildren(toggle)
  if (project || ticket) {
    const panel = tool(ticket ? "工单属性" : tab === "chat" && !smallProject.matches ? "项目工单与概览" : "项目属性与资源", ticket || tab === "overview" ? "panel" : "doc", () => {
      if (guardEditor()) return
      if (smallProject.matches) {
        const show = next => dialog({
          title: ticket ? "工单属性" : "项目概览",
          drawer: true, className: "mobile-side",
          fields: [ticket ? ticketProperties(next, next.board.tickets.find(t => t.id === ticket.id)) : properties(next)],
          watch: b => [b.profiles, b.stats, b.devices, b.bots, b.knowledge, b.grants, b.boardColumns, ticket && b.tickets], live: show })
        show(ctx)
      } else {
        filters[panelKey] = !showPanel
        display()
      }
    }, "properties-toggle")
    panel.setAttribute("aria-expanded", String(showPanel))
    if (ticket) {
      topbar.replaceChildren(...ticketHeader(ctx, ticket, toggle, panel).filter(Boolean))
    } else {
      const switcher = button(h("strong", "truncate", title), "folder", null, "header-title")
      switcher.title = title + " · 切换项目"
      ctx.boardControls = h("div", "board-tools")
      const activity = agents(ctx)
      topbar.append(popup(switcher, h("div", "view-choices", button("全部项目", "portfolio", () => navigate("projects"), "result"),
        projects.map(p => button(h("span", "truncate", p.name), "folder", () => activate(p.id), "result")))),
        ...projectTabs(manage, ctx), ctx.boardControls, h("span", "grow"))
      if (!manage) topbar.append(h("span", "role", [ctx.can("dispatch") && "可派工", ctx.can("review") && "可验收"].filter(Boolean).join(" · ") || "只读"))
      if (activity) topbar.append(activity)
      if (tab !== "overview") {
        panel.classList.add("side-button")
        panel.append(h("span", "", tab === "chat" && !smallProject.matches ? "工单与概览" : "概览"))
      }
      topbar.append(panel)
      if (ctx.can("dispatch")) topbar.append(tool("新建工单", "new", newTicket, "new-ticket"))
    }
  } else if (Object.hasOwn(settingsPages,tab)) {
    topbar.append(h("span","hint","个人设置"),icon("right"),h("strong","",title))
  } else if (guestHome) {
    topbar.append(h("strong","","已授权项目"),h("span","grow"),h("span","role","只读"))
  } else {
    const titleButton = button([h("strong", "truncate", title), icon("chevron")], workspace[tab][1], null, "header-title")
    const choices = Object.entries(workspace).filter(([key]) => !Object.hasOwn(settingsPages,key) && key!=="automations" && (key !== "teams" || board.user.admin))
      .map(([key, [label, glyph]]) => navigation(label, glyph, () => {
        if (key === "triage") filters.triageScope = {}
        navigate(key)
      }, key === tab))
    topbar.append(popup(titleButton, h("div", "view-choices", choices)))
    if (!hubKey(tab) && !ctx.view && !["views","workflows","squads","statistics"].includes(tab) && !Object.hasOwn(libraryTabs,tab)) {
      topbar.append(tool("搜索工作空间", "search", () => findWork(ctx)), h("span", "grow"))
      if (tab !== "teams") topbar.append(tool("新建工单", "plus", newTicket))
    }
  }
  const content = Object.hasOwn(settingsPages,tab) ? [preferencePage(ctx)] : guestHome ? [h("div","overview",projects.length ? projects.map(p =>
    button(h("span","truncate",p.name),"folder",()=>activate(p.id),"resource")) :
    [h("h3","","暂无可查看的项目"),hint("请联系项目管理员授权。")])] : Object.hasOwn(libraryTabs, tab) ? [libraryPage(ctx,topbar)] : ticket ? [ticketPage(ctx, ticket)] : tab === "views" ? allViews(ctx,topbar) : tab === "projects" ? directory(ctx, topbar) : tab === "overview" ? overview(ctx)
    : tab === "notifications" ? notificationPage(ctx)
    : tab === "workflows" ? [workspaceWorkflows(ctx,topbar)]
    : tab === "personal" ? [personalPage(ctx,topbar)]
    : tab === "documents" ? documentsPage(ctx,topbar,$("#rail"))
    : tab === "chat" ? [chatPage(ctx)]
    : tab === "squads" ? [squadPage(ctx,topbar)]
    : ["automations","rules"].includes(tab) ? [automationPage(ctx)]
    : tab === "statistics" ? [statisticsPage(ctx,topbar)]
    : tab === "usage" ? [usagePage(ctx)]
    : tab === "repositories" ? [repositoryList(ctx)]
    : tab === "connections" ? [connectionsPage(ctx)]
    : tab === "inbox" ? inbox(ctx) : tab === "activity" ? activity(ctx)
    : tab === "triage" ? triageList(ctx, triageProject)
    : ["issues", "unfiled", "mine", "checks", "running", "scheduled", "subscribed", "created"].includes(tab) ? workList(ctx,topbar)
    : ["board", "goals"].includes(tab) ? renderWork(ctx) : renderSettings(ctx)
  page.dataset.view = tab
  if (page.firstChild !== content[0] || content.length !== 1) page.replaceChildren(...content)
  if (!board.user.guest && ticket?.unread && document.visibilityState==="visible") markRead(ticket)
  $("main > .properties")?.remove()
  if (showPanel) $("main").append(ticket ? ticketProperties(ctx, ticket) : projectAside(ctx))
  const lanes = page.querySelector(".lanes")
  if (lanes && scroll != null) lanes.scrollLeft = scroll
  else if (lanes && ctx.view && tab !== "projects") {
    // Keep a board whose active columns are off screen from looking empty.
    // Only position on entry. Live refreshes preserve intentional scrolling.
    const first = lanes.querySelector("[data-ticket]")?.closest(".lane")
    if (first) {
      const box = first.getBoundingClientRect()
      const track = lanes.getBoundingClientRect()
      if (box.right > track.right) lanes.scrollLeft = box.left - track.left
    }
  }
  const search = $("main input[type=search]")
  if (search && lastSearch?.name === search.name) {
    if (tab === "knowledge") {
      search.value = lastSearch.value
      search.oninput()
    }
    if (focus === lastSearch) {
      if (search.closest(".pop-body")?.hidden) search.closest(".popup").firstChild.click()
      search.focus({ preventScroll: true })
      search.setSelectionRange(lastSearch.selectionStart, lastSearch.selectionEnd)
    }
  }
  const selected = $("#tabs [aria-current]")
  if (selected && compact.matches) selected.scrollIntoView({ inline: "nearest", block: "nearest" })
}

const reading = new Set()
function markRead(ticket) {
  const noticeCursor = board.noticeCursors?.[ticket.id]
  const key = [board.user.id,projectId,ticket.id,ticket.version,noticeCursor].join("/")
  if (reading.has(key)) return
  reading.add(key)
  api(contextRoot(projectId)+"/tickets/"+encodeURIComponent(ticket.id)+"/read",{version:ticket.version,noticeCursor})
    .catch(()=>toast("暂时无法更新阅读状态。"))
    .finally(()=>reading.delete(key))
}
document.addEventListener("visibilitychange",()=>{
  if (document.visibilityState==="visible" && tab==="ticket") {
    const item=board?.tickets?.find(t=>t.id===ticketId)
    if (item?.unread && !board.user.guest) markRead(item)
  }
})
function signature(data) {
  return JSON.stringify(data, (key, value) => key === "progress" ? undefined : key === "lastSeenAt" ? String(value).slice(0, 16) : value)
}
function refresh(force = false) {
  if (saving) return
  clearTimeout(timer)
  const request = {}
  activeRead = request
  request.done = readBoard(request, force)
  return request.done
}

async function loadSnapshot(request) {
  const current = () => request === activeRead
  const ticket = tab === "ticket" && ticketId
  const locate = async () => {
    const row = await api("/tickets/" + encodeURIComponent(ticket) + "/location")
    if (!current() || tab !== "ticket" || ticket !== ticketId) return false
    request.destination = row
    return true
  }
  // A deep link can outlive both the source project and the viewer's membership.
  // Never fetch the project named in a stale ticket URL before checking access.
  const resolving = ticket && !board?.tickets?.some(t => t.id === ticket)
  if (resolving) {
    try {
      if (!await locate()) return
    } catch (error) {
      if (error.status === 401 && !board?.user) return api("/board")
      throw error
    }
  }
  // Discover guests without ever requesting workspace resources on their behalf.
  if (!ticket && !board?.user && (!projectId || needsLibrary(tab) || hubKey(tab))) {
    const initial = await api("/board")
    if (!current()) return
    if (!initial.user || initial.user.guest) return initial
  }
  const target = resolving ? request.destination.projectId : projectId
  const params = new URLSearchParams(board?.user?.guest && !target ? {} : contextParams(target))
  if (needsLibrary(tab)) params.set("library","1")
  const agent = new URL(location.href).searchParams.get("agent")
  if (agent && ["agents","myAgents"].includes(tab)) params.set("agent",agent)
  if (hubKey(tab) || tab==="rules" || tab==="statistics") params.set("hub", tab)
  let next
  try {
    next = await api("/board" + (params.size ? "?"+params : ""))
  } catch (error) {
    if (!ticket || resolving || ![403,404].includes(error.status)) throw error
  }
  if (current() && ticket && !resolving && (!next || (next.user && !next.tickets.some(t => t.id === ticket)))) {
    // Another user moved this open ticket. Reload under the destination's grants.
    if (!await locate()) return
    return api("/board?" + new URLSearchParams(contextParams(request.destination.projectId)))
  }
  return next
}

// A project event can supersede the refresh awaited by a save. Follow the
// newer read so the next dialog sees the saved object, even if reads overlap.
async function readBoard(request, force) {
  if (!board) session.replaceChildren(h("div", "loader", icon("logo"), "正在打开工作空间…"))
  try {
    const next = await loadSnapshot(request)
    if (activeRead !== request) return activeRead?.done
    if (!next) return
    const link = readAccountLink()
    if (!next.user || link) {
      applyPreferences({ theme:"dark", density:"standard" })
      const expired = board?.user && !next.user
      const destination = tab
      reset()
      if (expired || next.setup) chooseProject(null)
      else tab = destination
      board = link && next.user ? { user: null } : next
      login(next.setup, link, next.user)
      if (expired) toast("登录已失效，请重新登录。")
      return
    }
    if (board?.user && board.user.id !== next.user.id) {
      reset()
      chooseProject(null)
      return refresh()
    }
    if (request.destination) {
      if (tab !== "ticket" || ticketId !== request.destination.id) return
      relocateTicket(request.destination)
    }
    if (next.user.guest) {
      libraryProject = null
      if (!guestViews.has(tab) || (!board?.user && tab === "projects") || (!next.projectId && !Object.hasOwn(settingsPages,tab))) {
        tab = next.projectId ? "overview" : "projects"
        chooseProject(next.projectId)
      }
    }
    if (projectId && projectId !== next.projectId) throw Object.assign(new Error(), { status: 403 })
    for (const ticket of next.tickets) Object.assign(ticket, next.ticketActions?.[ticket.id])
    const changedRole = board?.user && (board.projectId !== next.projectId ||
      signature(next.permissions) !== signature(board.permissions))
    if (changedRole) {
      if (board.projectId || !edit?.ticketEntry) closeModal()
      cancelDrag()
    }
    // A concurrent rename cannot replace an unsaved overview. A membership
    // or role change, on the other hand, always refreshes the current scope.
    const sameAccess = board?.user && signature(board.projectActions) === signature(next.projectActions)
    if (!force && !changedRole && sameAccess &&
        (busyEditing() || isDragging() || $(".ticket-menu .pop-body:not([hidden]), .properties .pop-body:not([hidden]), .project-tile.dragging, .project-pop:popover-open, .issue-side .triage-picker-menu:popover-open, .triage-heading .triage-picker-menu:popover-open, .view-pop .pop-body:not([hidden]), .resizing"))) return
    // Refresh relative due dates after local midnight, even when the server
    // snapshot is unchanged and a background tab has just woken up.
    next.calendarDay = new Date().toDateString()
    const changed = force || signature(next) !== signature(board)
    board = next
    subscribe(() => board, refresh)
    updateFeeds(board)
    message($("#network"))
    if (!changed) return
    if (projectId !== board.projectId) chooseProject(board.projectId)
    menu(shell.classList.contains("opened"))
    shell.hidden = false
    session.replaceChildren()
    watchDialog()
    display()
    if (libraryProject) {
      const open = libraryProject === board.projectId && tab === "overview"
      libraryProject = null
      if (open) {
        chooseProject(projectId)
        workflowLibrary(context())
      }
    }
  } catch (error) {
    if (activeRead !== request) return activeRead?.done
    if (tab === "ticket" && [400,403,404].includes(error.status)) {
      reset()
      chooseProject(null)
      toast("工单不存在或你没有查看权限。")
      return refresh()
    }
    if (error.status === 401 || (projectId && [403, 404].includes(error.status))) {
      const destination = tab
      reset()
      if (error.status !== 401 && hubKey(destination)) tab = destination
      chooseProject(null)
      toast("登录或项目权限已变化，已清除原项目内容。")
      if (error.status !== 401) return refresh()
      login(false)
      return
    }
    const notice = "无法连接服务，稍后将自动重试。"
    if (board?.user) message($("#network"), notice)
    else session.replaceChildren(h("div", "loader", notice, button("重试", "refresh", refresh)))
  } finally {
    if (activeRead === request && (board?.user || !session.querySelector("form"))) {
      timer = setTimeout(refresh, 2200)
    }
  }
}

window.addEventListener("hashchange", () => {
  if (/^#(invite|reset)=/.test(location.hash)) refresh()
})
refresh()
