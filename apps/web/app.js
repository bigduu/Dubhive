import { button, field, h, hint, icon, submit, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"
import { activity, directory, inbox, overview, properties } from "./projects.js"
import { projectForm } from "./onboarding.js"
import { navigation, workspace, workList, renderShell, findWork } from "./shell.js"
import { createTicket, renderWork, detail } from "./work.js"
import { renderSettings } from "./settings.js"

const $ = selector => document.querySelector(selector)
const modal = $("#modal")
const session = $("#session")
const shell = $("#shell")
const page = $("#page")
const tabs = {
  overview: ["概览", "dashboard"], board: ["工单", "board"], activity: ["动态", "history"], goals: ["目标", "target"], bots: ["Bot", "bot"],
  knowledge: ["知识库", "book"], devices: ["执行设备", "device"], access: ["项目权限", "lock"],
}
let board, edit, timer, toastTimer
let projectId = new URL(location.href).searchParams.get("project")
const narrow = matchMedia("(max-width: 1099px)")
const compact = matchMedia("(max-width: 620px)")
const smallProject = matchMedia("(max-width: 799px)")
smallProject.onchange = () => display()
document.documentElement.dataset.theme = localStorage.getItem("dubhive.theme") === "light" ? "light" : "dark"
function toggleTheme() {
  const root = document.documentElement
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"
  localStorage.setItem("dubhive.theme", root.dataset.theme)
  display()
  $("#theme").focus()
}
const requested = new URL(location.href).searchParams.get("view")
let tab = Object.hasOwn(workspace, requested) || Object.hasOwn(tabs, requested) ? requested : projectId ? "overview" : "projects"
let filters = {}
let serial = 0, saving = false

function message(target, text = "") {
  target.hidden = !text
  target.textContent = text
}
function toast(text) {
  message($("#toast"), text)
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => message($("#toast")), 4200)
}

async function api(path, data) {
  const response = await fetch("/api" + path, {
    method: data ? "POST" : "GET", body: data && JSON.stringify(data),
    headers: data && { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000), cache: "no-store",
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error || "服务暂时无法处理，请稍后重试。"), { status: response.status })
  }
  return result
}

function closeModal() {
  if (saving) return
  modal.close()
  modal.replaceChildren()
  edit = null
}
modal.oncancel = event => { event.preventDefault(); closeModal() }

function dialog(config) {
  if (saving) return
  const { title, eyebrow, fields, actions, drawer, wide, watch, onSubmit, init } = config
  const fail = h("p", { className: "error", role: "alert", hidden: true })
  const cancel = button("取消", null, closeModal)
  const fieldset = h("fieldset", "",
    h("header", "dialog-head", h("div", "", eyebrow && h("div", "eyebrow", eyebrow),
      h("h2", { id: "modal-title" }, title)), tool("关闭", "cross", closeModal)),
    h("div", "dialog-body", ...fields),
    h("footer", { className: "dialog-foot", hidden: !actions?.length }, fail,
      h("div", "actions", !drawer && onSubmit && cancel, actions)))
  const form = h("form", {}, fieldset)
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
  const first = drawer ? ".dialog-head button" : 'input:not([type="checkbox"]), textarea, select'
  form.querySelector(first)?.focus({ preventScroll: true })
}

function watchDialog() {
  if (!edit?.watch || edit.stale || JSON.stringify(edit.watch(board)) === edit.key) return
  if (edit.live) return edit.live(context())
  edit.stale = true
  for (const control of modal.querySelectorAll('[type="submit"], select, input[type=checkbox]')) control.disabled = true
  message(edit.fail, "这项内容已更新。请保留需要的草稿，关闭后重新打开再操作。")
}

function chooseProject(id) {
  projectId = id
  const url = new URL(location.href)
  if (id && Object.hasOwn(tabs, tab)) url.searchParams.set("project", id)
  else url.searchParams.delete("project")
  if (tab === "projects") url.searchParams.delete("view")
  else url.searchParams.set("view", tab)
  if (url.href !== location.href) history.replaceState(null, "", url)
}
function reset() {
  closeModal()
  menu(false)
  board = null
  tab = "projects"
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
  const scoped = path.startsWith("/") ? path : "/projects/" + encodeURIComponent(projectId) + "/" + path
  const auth = ["/logout", "/login", "/setup"].includes(path)
  clearTimeout(timer)
  ++serial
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
  saving = false
  fields.disabled = false
  closeModal()
  if (auth || path === "/projects") {
    const destination = tab
    reset()
    if (path === "/login") {
      // Resolve a bookmarked project under the new session's actual permissions.
      tab = destination
      chooseProject(projectId)
    } else {
      if (!auth) tab = "overview"
      chooseProject(auth ? null : result.id)
    }
  }
  if (success) toast(success)
  const project = projectId
  const owner = board?.user?.id
  after?.(result)
  await refresh()
  if (board?.user && owner === board.user.id && project === projectId && !edit) command.reopen?.(context())
}

function brand() {
  return h("div", "brand", icon("logo"), h("strong", "", "Dubhive"), h("span", "", "枢巢"))
}

function login(setup) {
  const title = setup ? "初始化工作空间" : "登录枢巢"
  const fail = h("p", { className: "error", role: "alert", hidden: true })
  const fields = h("fieldset", "",
    h("h1", "", title),
    hint(setup ? "创建首个管理员账号，用于管理本空间的成员和团队。" : "使用工作空间分配的账号继续。"),
    field("用户名", "name", { placeholder: "输入用户名", autocomplete: "username", autofocus: true }),
    field("密码", "password", { type: "password", minLength: 8, maxLength: 128,
      placeholder: setup ? "至少 8 位字符" : "输入密码", autocomplete: setup ? "new-password" : "current-password" }),
    setup && field("确认密码", "confirm", { type: "password", autocomplete: "new-password", placeholder: "再次输入密码" }),
    fail, submit(setup ? "创建并进入" : "登录", "arrow"))
  const form = h("form", { id: "login" }, fields)
  form.onsubmit = event => {
    event.preventDefault()
    const { name, password, confirm } = Object.fromEntries(new FormData(form))
    if (setup && password !== confirm) return message(fail, "两次输入的密码不一致。")
    mutate({ path: setup ? "/setup" : "/login", data: { name, password } }, fail, fields)
  }
  session.replaceChildren(h("div", "login-layout",
    h("div", "login-cover", brand(), h("div", "cover-art", icon("hive")),
      h("div", "cover-copy", h("h2", "", "管理项目，协同智能体。"),
        h("p", "", "为项目确定目标，调度本地 Agent，逐轮验收交付。"))),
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
    if (!$("#rail").inert) $("#rail button").focus()
  } else {
    shell.classList.toggle("collapsed")
    menu(false)
  }
}
$("#shade").onclick = () => menu(false)
narrow.onchange = compact.onchange = () => menu(false)
document.addEventListener("keydown", event => {
  if (!board?.user || modal.open || saving) return
  if (event.key === "Escape" && shell.classList.contains("opened")) {
    menu(false)
    $("#hamburger").focus()
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault()
    menu(false)
    findWork(context())
  }
})

function newProject() {
  menu(false)
  projectForm(context(), true)
}

// Global shortcuts always ask which project to work in if the scope is ambiguous.
function scope(view, create = false) {
  menu(false)
  const choices = board.projects.filter(p => !create || board.projectActions[p.id].dispatch)
  const choose = async id => {
    await activate(id, view)
    if (create && tab === view && board?.projectId === id && board.permissions.includes("dispatch")) createTicket(context())
  }
  const selected = choices.find(p => Object.hasOwn(tabs, tab) && p.id === projectId)
  if (selected || choices.length === 1) return choose((selected ?? choices[0]).id)
  if (!board.projects.length) return newProject()
  dialog({
    title: (create ? "新建工单" : tabs[view][0]) + " · 选择项目",
    fields: choices.length ? [h("div", "results", choices.map(p => button(p.name, "folder", () => choose(p.id), "result")))]
      : [hint("你还没有可派工的项目。可以新建一个项目，或请项目管理员授予派工权限。"), button("新建项目", "plus", newProject)],
    watch: next => [next.projects, next.projectActions], live: () => scope(view, create),
  })
}
const newTicket = () => scope("board", true)

async function activate(id, view = "overview") {
  if (saving) return
  if (id === projectId) return navigate(view)
  const { directory, expanded } = filters
  reset()
  filters = { directory, expanded }
  tab = view
  chooseProject(id)
  await refresh()
}

async function openTicket(row, target = "board") {
  await activate(row.projectId, target)
  if (tab !== target || board?.projectId !== row.projectId) return
  if (!board.tickets.some(t => t.id === row.id)) return toast("工单已不存在或访问权限已变更。")
  detail(context(), row.id)
}

async function openReview(row) {
  await activate(row.projectId, "inbox")
  if (tab !== "inbox" || board?.projectId !== row.projectId) return
  if (!board.reviews.some(item => item.id === row.id)) return toast("这份交付已处理或验收权限已变更。")
  detail(context(), row.id)
}

function navigate(name) {
  menu(false)
  closeModal()
  tab = name
  chooseProject(projectId)
  display()
  page.scrollTo(0, 0)
}

function context() {
  return { board, tab, can: name => board.permissions.includes(name),
    dialog, closeModal, navigate, filters, activate, openReview, openTicket, redraw: display, toast,
    newProject, newTicket, scope, menu, refresh, toggleTheme }
}

function projectTabs(manage) {
  const visible = Object.entries(tabs).filter(([key]) => key !== "access" || manage)
  return h("nav", { id: "tabs", "aria-label": "项目导航" }, visible.map(([key, [label]]) => {
    const el = navigation(label, null, () => navigate(key), tab === key)
    if (key === "board") el.append(h("small", "", board.tickets.length))
    el.dataset.tab = key
    return el
  }))
}

function display() {
  if (!board?.user) return
  const { projects, permissions } = board
  const manage = permissions.includes("manage")
  if (tab === "teams" && !board.user.admin) tab = "projects"
  if (tab === "access" && !manage) tab = "overview"
  const item = projects.find(p => p.id === projectId)
  if (!item && !Object.hasOwn(workspace, tab)) tab = "projects"
  const project = tabs[tab] && item
  const title = project?.name ?? workspace[tab][0]
  document.title = title + " · Dubhive"
  const focus = document.activeElement
  const lastSearch = $("main input[type=search]")
  const scroll = page.querySelector(".lanes")?.scrollLeft
  const topbar = $("#topbar")
  const showPanel = project && !smallProject.matches && (filters.showPanel ?? tab === "overview")
  const ctx = context()
  dismiss()
  renderShell(ctx, project)
  const toggle = tool("切换导航", "panel", toggleMenu, "hamburger")
  toggle.setAttribute("aria-expanded", String(!$("#rail").inert))
  toggle.setAttribute("aria-controls", "rail")
  topbar.replaceChildren(toggle)
  if (project) {
    const switcher = button([h("strong", "truncate", title), icon("chevron")], "folder", null, "header-title")
    topbar.append(popup(switcher, h("div", "view-choices", button("全部项目", "portfolio", () => navigate("projects"), "result"),
      projects.map(p => button(h("span", "truncate", p.name), "folder", () => activate(p.id), "result")))),
      projectTabs(manage), h("span", "grow"))
    if (!manage) topbar.append(h("span", "role", [permissions.includes("dispatch") && "可派工",
      permissions.includes("review") && "可验收"].filter(Boolean).join(" · ") || "只读"))
    const panel = tool("项目属性与资源", "panel", () => {
      if (smallProject.matches) {
        const show = next => dialog({ title: next.board.projects.find(p => p.id === next.board.projectId).name,
          drawer: true, fields: [properties(next)],
          watch: b => [b.profiles, b.stats, b.devices, b.bots, b.knowledge, b.grants], live: show })
        show(ctx)
      } else {
        filters.showPanel = !showPanel
        display()
      }
    }, "properties-toggle")
    panel.setAttribute("aria-expanded", String(showPanel))
    topbar.append(panel)
    if (ctx.can("dispatch") && tab !== "board") topbar.append(tool("新建工单", "plus", newTicket, "new-ticket"))
  } else {
    const titleButton = button([h("strong", "truncate", title), icon("chevron")], workspace[tab][1], null, "header-title")
    const choices = Object.entries(workspace).filter(([key]) => key !== "teams" || board.user.admin)
      .map(([key, [label, glyph]]) => navigation(label, glyph, () => navigate(key), key === tab))
    topbar.append(popup(titleButton, h("div", "view-choices", choices)))
    if (tab !== "projects") {
      topbar.append(tool("搜索工作空间", "search", () => findWork(ctx)), h("span", "grow"))
      if (tab !== "teams") topbar.append(tool("新建工单", "plus", newTicket))
    }
  }
  const content = tab === "projects" ? directory(ctx, topbar) : tab === "overview" ? overview(ctx)
    : tab === "inbox" ? inbox(ctx) : tab === "activity" ? activity(ctx)
    : ["issues", "running", "scheduled"].includes(tab) ? workList(ctx)
    : ["board", "goals"].includes(tab) ? renderWork(ctx) : renderSettings(ctx)
  page.dataset.view = tab
  page.replaceChildren(...content)
  $("main > .properties")?.remove()
  if (showPanel) $("main").append(properties(ctx))
  const lanes = page.querySelector(".lanes")
  if (scroll && lanes) lanes.scrollLeft = scroll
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
  if (selected) selected.parentNode.scrollLeft = Math.max(0, selected.offsetLeft - selected.parentNode.clientWidth / 2)
}

function signature(data) {
  return JSON.stringify(data, (key, value) => key === "lastSeenAt" ? String(value).slice(0, 16) : value)
}
async function refresh() {
  if (saving) return
  clearTimeout(timer)
  const mine = ++serial
  if (!board) session.replaceChildren(h("div", "loader", icon("logo"), "正在打开工作空间…"))
  try {
    const next = await api("/board" + (projectId ? "?project=" + encodeURIComponent(projectId) : ""))
    if (serial !== mine) return
    if (!next.user) {
      const expired = board?.user
      const destination = tab
      reset()
      if (expired || next.setup) chooseProject(null)
      else tab = destination
      board = next
      login(next.setup)
      if (expired) toast("登录已失效，请重新登录。")
      return
    }
    if (board?.user && board.user.id !== next.user.id) {
      reset()
      chooseProject(null)
      return refresh()
    }
    if (projectId && projectId !== next.projectId) throw Object.assign(new Error(), { status: 403 })
    if (board?.user && signature(next.permissions) !== signature(board.permissions)) closeModal()
    const changed = signature(next) !== signature(board)
    board = next
    message($("#network"))
    if (!changed) return
    if (projectId !== board.projectId) chooseProject(board.projectId)
    menu(shell.classList.contains("opened"))
    shell.hidden = false
    session.replaceChildren()
    watchDialog()
    display()
  } catch (error) {
    if (serial !== mine) return
    if (error.status === 401 || (projectId && [403, 404].includes(error.status))) {
      reset()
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
    if (serial === mine && (board?.user || !session.querySelector("form"))) {
      timer = setTimeout(refresh, 2200)
    }
  }
}

refresh()
