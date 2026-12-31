import { avatar, button, field, h, hint, icon, submit, tool } from "./ui.js"
import { directory, inbox, overview, projectForm, mark } from "./projects.js"
import { renderWork, detail } from "./work.js"
import { renderSettings } from "./settings.js"

const $ = selector => document.querySelector(selector)
const modal = $("#modal")
const session = $("#session")
const shell = $("#shell")
const page = $("#page")
const tabs = {
  overview: ["概览", "dashboard"], board: ["工单", "board"], goals: ["目标", "target"], bots: ["Bot", "bot"],
  knowledge: ["知识库", "book"], devices: ["执行设备", "device"], access: ["项目权限", "lock"],
}
let board, edit, timer, toastTimer
let projectId = new URL(location.href).searchParams.get("project")
const workspace = { projects: ["全部项目", "projects"], inbox: ["待我验收", "inbox"], teams: ["成员与团队", "group"] }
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
  modal.className = drawer ? "drawer" : wide ? "wide" : ""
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
  for (const element of [session, $("#rail"), $("#topbar"), page]) element.replaceChildren()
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
    reset()
    if (!auth) tab = "overview"
    chooseProject(auth ? null : result.id)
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
  shell.classList.toggle("opened", show)
  $("#shade").hidden = !show
  $("#rail").inert = !show && matchMedia("(max-width: 820px)").matches
}
$("#shade").onclick = () => menu(false)
matchMedia("(max-width: 820px)").onchange = () => menu(false)
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !modal.open) menu(false)
})

const newProject = () => projectForm(context(), true)
async function activate(id, view = "overview") {
  if (saving) return
  if (id === projectId) return navigate(view)
  reset()
  tab = view
  chooseProject(id)
  await refresh()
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
  window.scrollTo(0, 0)
}
function navigation(text, glyph, action, active) {
  const el = button(text, glyph, action, "nav-link")
  if (active) el.setAttribute("aria-current", "page")
  return el
}
function sidebar(project) {
  const { user, projects } = board
  const links = projects.map(item => {
    const link = navigation(h("span", "truncate", item.name), null, () => activate(item.id),
      item.id === projectId && !!project)
    link.prepend(mark(item))
    const { total, accepted } = board.stats[item.id]
    if (total > accepted) link.append(h("span", "counter", total - accepted))
    link.title = item.name
    link.dataset.project = item.id
    return link
  })
  const logout = () => dialog({
    title: "退出登录", fields: [hint("退出「" + user.name + "」的当前会话。已开始的任务会继续执行。")],
    actions: [submit("退出登录", "exit")], onSubmit: () => ({ path: "/logout", data: {} }),
  })
  return [
    h("div", "rail-head", brand(), tool("关闭导航", "cross", () => menu(false))),
    h("nav", { "aria-label": "空间导航" },
      Object.entries(workspace).filter(([key]) => key !== "teams" || user.admin).map(([key, [label, glyph]]) => {
        const link = navigation(label, glyph, () => navigate(key), tab === key)
        link.dataset.view = key
        if (key === "inbox" && board.reviews.length) link.append(h("span", "counter focus", board.reviews.length))
        return link
      })),
    h("div", "rail-label", h("span", "", "项目"), tool("新建项目", "plus", newProject, "new-project")),
    h("nav", { id: "projects", "aria-label": "切换项目" }, ...links),
    h("div", "account", avatar(user), h("div", "grow", h("strong", "truncate", user.name),
      h("small", "", user.admin ? "空间管理员" : "空间成员")), tool("退出登录", "exit", logout, "logout")),
  ]
}

function context() {
  return { board, tab, can: name => board.permissions.includes(name),
    dialog, closeModal, navigate, filters, activate, openReview, redraw: display, toast }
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
  const lastSearch = page.querySelector("input[type=search]")
  const scroll = page.querySelector(".lanes")?.scrollLeft
  const previous = $("#projects")?.scrollTop
  $("#rail").replaceChildren(...sidebar(project))
  $("#projects").scrollTop = previous || 0
  $("#topbar").replaceChildren(...[
    tool("展开导航", "menu", () => { menu(true); $("#rail button").focus() }, "hamburger"),
    ...(project ? [button("项目", "folder", () => navigate("projects"), "crumb"), icon("right")] : [icon(workspace[tab][1])]),
    h("strong", "truncate", title),
    tab === "projects" && h("span", "count", projects.length),
    h("span", "grow"),
    project && !manage && h("span", "role", [permissions.includes("dispatch") && "可派工",
      permissions.includes("review") && "可验收"].filter(Boolean).join(" · ") || "只读"),
    project && manage && tab !== "overview" && tool("修改项目属性", "edit", () => projectForm(context()), "rename-project"),
    tool("刷新", "refresh", refresh, "refresh")].filter(Boolean))
  const children = []
  if (project) {
    const visible = Object.entries(tabs).filter(([key]) => key !== "access" || manage)
    const links = visible.map(([key, [label, glyph]]) => {
      const el = navigation(label, glyph, () => navigate(key), tab === key)
      el.dataset.tab = key
      return el
    })
    children.push(h("nav", { id: "tabs", "aria-label": "项目导航" }, ...links))
  }
  const content = tab === "projects" ? directory(context()) : tab === "overview" ? overview(context()) : tab === "inbox" ? inbox(context())
    : ["board", "goals"].includes(tab) ? renderWork(context()) : renderSettings(context())
  page.dataset.view = tab
  page.replaceChildren(...children, ...content)
  const lanes = page.querySelector(".lanes")
  if (scroll && lanes) lanes.scrollLeft = scroll
  const search = page.querySelector("input[type=search]")
  if (search && lastSearch?.name === search.name) {
    if (tab === "knowledge") {
      search.value = lastSearch.value
      search.oninput()
    }
    if (focus === lastSearch) {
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
      reset()
      chooseProject(null)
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
