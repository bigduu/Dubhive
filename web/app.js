const $ = selector => document.querySelector(selector)
const create = $("#create")
const detail = $("#detail")
const editor = $("#editor")
const statuses = {
  backlog: "待派工", queued: "排队中", running: "执行中",
  review: "待验收", accepted: "已验收", rework: "已退回", failed: "派工失败",
}
const events = {
  "ticket.created": "创建工单", "assignment.queued": "提交派工",
  "assignment.running": "开始执行", "assignment.submitted": "提交交付证据",
  "assignment.failed": "派工失败", "ticket.accepted": "验收通过", "ticket.rework": "退回返工",
}
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" })
let board
let platform
let projectId = new URL(location.href).searchParams.get("project")
let detailState
let filter = ""
let activeId
let reviewVersion = null
let timer
let request = 0
let saving = false

function node(tag, className, ...children) {
  const element = document.createElement(tag)
  if (className) element.className = className
  element.append(...children)
  return element
}

function message(element, text = "") {
  element.textContent = text
  element.hidden = !text
}

async function api(path, body) {
  const options = body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { cache: "no-store" }
  const response = await fetch("/api/" + path, { ...options, signal: AbortSignal.timeout(12000) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || "操作未完成，请刷新看板。")
  return result
}

const goal = id => board.goals.find(item => item.id === id)
const rounds = id => board.assignments.filter(item => item.ticketId === id).reverse()
const ticketNumber = ticket => "D-" + String(board.tickets.findIndex(item => item.id === ticket.id) + 1).padStart(3, "0")
const time = value => node("time", "", date.format(new Date(value)))
const pending = ticket => ["queued", "running"].includes(ticket.status)

function renderHost() {
  const { id, workspace } = board.host
  const bamboo = id === "bamboo"
  const host = $("#host")
  host.classList.toggle("bamboo", bamboo)
  message(host, bamboo ? "Bamboo 本机执行" : "本地模拟执行")
  $("#welcome p").textContent = bamboo
    ? "把目标拆成工单，派给本机 Bamboo，再根据交付证据验收。"
    : "把目标拆成工单，派给本地模拟主机，再根据交付证据验收。"
  $("#workspace").hidden = !bamboo
  if (bamboo) {
    const busy = board.tickets.find(pending)
    $("#workspace-path").textContent = workspace
    $("#capacity").textContent = busy
      ? ticketNumber(busy) + " · " + statuses[busy.status]
      : "一次执行一张工单"
  }
}

function dispatchBlock(assignments) {
  if (assignments.some(item => item.hostId !== board.host.id)) {
    return "本工单的执行主机与当前主机不一致，请切回原主机后再派工。"
  }
  // The host is shared by all goals, including those hidden by the filter.
  const busy = board.host.id === "bamboo" && board.tickets.find(pending)
  return busy ? "Bamboo 一次只接收一张工单。请等 " + ticketNumber(busy) + " 交付后再派工。" : ""
}

function selectGoal(id) {
  filter = id
  platform?.selectView("board")
  render()
}

function renderGoals() {
  const choices = [{ id: "", title: "全部目标" }, ...board.goals]
  $("#filter").replaceChildren(...choices.map(item => new Option(item.title, item.id)))
  $("#filter").value = filter
  $("#goals").replaceChildren(...choices.map(item => {
    const count = item.id ? board.tickets.filter(ticket => ticket.goalId === item.id).length : board.tickets.length
    const button = node("button", "", item.title, node("span", "", String(count)))
    button.dataset.goal = item.id
    button.setAttribute("aria-pressed", String(item.id === filter))
    button.onclick = () => selectGoal(item.id)
    return button
  }))
}

function card(ticket) {
  const last = rounds(ticket.id)[0]
  const phase = last?.status ?? ticket.status
  const label = last ? "第 " + last.generation + " 轮 · " + statuses[phase] : ""
  const button = node("button", "card " + phase,
    node("span", "row", node("span", "code", ticketNumber(ticket)), label),
    node("strong", "", ticket.title), node("small", "", goal(ticket.goalId).title))
  if (board.projects) {
    const booking = board.schedules.find(s => s.ticketId === ticket.id && s.status === "scheduled")
    if (booking) button.append(node("small", "booking", "已预约 · ", time(booking.runAt)))
    else if (last?.botName) button.append(node("small", "", [last.botName, last.connectionName].filter(Boolean).join(" · ")))
  }
  if (last?.warning) button.append(node("span", "warning", last.warning))
  button.dataset.ticket = ticket.id
  button.onclick = () => openTicket(ticket)
  return button
}

function openTicket(ticket) {
  if (filter && filter !== ticket.goalId) selectGoal(ticket.goalId)
  activeId = ticket.id
  reviewVersion = null
  detailState = undefined
  detail.querySelector("form").reset()
  message(detail.querySelector(".error"))
  renderDetail(ticket)
  detail.showModal()
  detail.scrollTop = 0
}

function render() {
  const focus = document.activeElement.dataset
  const empty = board.projects && !board.projectId
  $("aside").hidden = !!empty
  document.body.classList.toggle("no-project", !!empty)
  $("#board-area h1").textContent = empty ? "项目空间" : "工单看板"
  if (board.projects) platform.render(board)
  else renderHost()
  renderGoals()
  const tickets = board.tickets.filter(ticket => !filter || ticket.goalId === filter)
  const accepted = tickets.filter(ticket => ticket.status === "accepted").length
  const ready = board.goals.length > 0
  $("#new-ticket").hidden = !ready
  $("#welcome").hidden = ready
  message($("#notice"), ready ? "共 " + tickets.length + " 张工单　·　已验收 " + accepted + " 张" : "")
  $("#board").replaceChildren()
  if (!ready) return
  for (const phase of ["backlog", "running", "review", "accepted"]) {
    const items = tickets.filter(ticket => phase === "running" ? pending(ticket) : ticket.status === phase)
    const title = node("h2", "", statuses[phase], node("span", "", String(items.length)))
    if (phase === "backlog") {
      const add = node("button", "icon", node("span", "plus"))
      add.setAttribute("aria-label", "在待派工列添加工单")
      add.onclick = () => openCreate(true)
      title.append(add)
    }
    const lane = node("section", "lane " + phase, title, ...items.reverse().map(card))
    if (!items.length) lane.append(node("p", "empty", "暂无" + statuses[phase] + "工单"))
    $("#board").append(lane)
  }
  if (!detail.open && !create.open) {
    const previous = [...document.querySelectorAll("[data-goal], [data-ticket]")].find(button =>
      button.dataset.goal === focus.goal && button.dataset.ticket === focus.ticket)
    previous?.focus({ preventScroll: true })
  }
}

function evidence(assignment) {
  const { generation, result, review, status, executionId, warning, hostId, binding } = assignment
  const host = { bamboo: "Bamboo 本机执行", acp: "ACP 真实执行", demo: "主机 demo · 本地模拟执行" }[hostId] ?? "未知执行端"
  const identity = [assignment.botName, assignment.connectionName, host].filter(Boolean).join(" · ")
  const article = node("article", "",
    node("div", "row", node("strong", "", "第 " + generation + " 轮"), node("span", "status " + status, statuses[status])),
    node("p", "caption", identity + " · ", time(assignment.createdAt)))
  if (assignment.knowledgeSources?.length) {
    article.append(node("p", "", "随工单附加的知识 · " + assignment.knowledgeSources.map(item => item.title).join("、")))
  }
  if (warning) article.append(node("p", "warning", warning))
  if (hostId === "bamboo" && pending(assignment)) {
    article.append(node("p", "", "请在 Bamboo 中查看进度并处理审批。"))
  }
  if (hostId === "acp" && pending(assignment)) article.append(node("p", "", "请在本机客户端查看 ACP 进度并处理审批。"))
  if (result) {
    article.append(node("p", "delivery", result.summary))
    if (result.checks.length) {
      article.append(node("strong", "checks-label", "检查记录"),
        node("ul", "", ...result.checks.map(check => node("li", "", check))))
    }
    article.append(node("p", "caption", result.terminated ? "执行已终止" : "尚未确认终止"))
  }
  const ids = [
    ["交付版本", result?.revision], ["执行 ID", executionId ?? binding?.runId],
    ["会话 ID", binding?.sessionId], ["会话创建时间", binding?.sessionCreatedAt],
    ["消息 ID", binding?.messageId], ["输入序号", binding?.ingressSeq],
  ].filter(([, value]) => value != null)
  if (ids.length) {
    article.append(node("div", "identities", ...ids.map(([name, value]) => node("code", "", name + "　" + value))))
  }
  if (review) {
    const decision = review.decision === "accept" ? "验收通过" : "退回返工"
    article.append(node("p", "decision", decision + (review.note ? " · " + review.note : "")))
  }
  return article
}

function renderDetail(ticket) {
  // A review belongs to the delivery the user opened. Polling another ticket
  // must neither replace the focused controls nor retarget a draft decision.
  if (reviewVersion !== null) {
    if (ticket.version !== reviewVersion) {
      for (const action of $("#actions").children) action.disabled = true
      detail.querySelector("form").onsubmit = event => event.preventDefault()
      message(detail.querySelector(".error"), "工单已更新，本次验收已锁定。请复制需要保留的意见，关闭后重新打开工单。")
    }
    return
  }
  const assignments = rounds(ticket.id)
  const busy = board.tickets.find(pending)
  const signature = board.projects && JSON.stringify([ticket, assignments, ticket.status === "backlog" &&
    [busy?.id, board.bots, board.connections, board.knowledge, board.schedules.filter(s => s.ticketId === ticket.id)]])
  if (signature && detailState === signature) return
  const draft = detailState && ticket.status === "backlog" ? new FormData(detail.querySelector("form")) : new FormData()
  detailState = signature
  if (ticket.status === "review") reviewVersion = ticket.version
  const { id: hostId, workspace } = board.host
  const bamboo = hostId === "bamboo"
  const title = node("h2", "", ticket.title)
  title.id = "ticket-title"
  const history = node("details", "", node("summary", "", "操作记录"))
  for (const event of board.events.filter(event => event.ticketId === ticket.id).reverse()) {
    history.append(node("div", "row", time(event.createdAt), events[event.type] ?? event.type))
  }
  history.open = $("#content details")?.open && detail.open
  $("#reference").textContent = ticketNumber(ticket) + " / 工单详情"
  $("#content").replaceChildren(node("span", "status " + ticket.status, statuses[ticket.status]), title,
    node("p", "caption", goal(ticket.goalId).title),
    ...(ticket.description ? [node("h3", "", "工单描述"), node("p", "", ticket.description)] : []),
    node("h3", "", "验收标准"), node("p", "", ticket.acceptance),
    node("h3", "", "交付证据"),
    ...(assignments.length ? assignments.map(evidence) : [node("p", "", board.projects
      ? "交付后，可在此查看本轮结果和执行记录。" : bamboo
      ? "尚未派工。Bamboo 完成后，可在此查看交付正文和执行记录。"
      : "派工后由本地模拟主机执行，不会修改真实工作区。")]), history)

  const actions = $("#actions")
  actions.replaceChildren()
  const note = $("#dispatch-note")
  note.replaceChildren()
  note.hidden = true
  $("#feedback").hidden = ticket.status !== "review"
  const button = (name, label, className) => {
    const action = node("button", className, label)
    action.value = name
    action.disabled = saving
    actions.append(action)
    return action
  }
  if (ticket.status === "backlog" && board.projects) {
    platform.dispatch(ticket, draft, busy, assignments.find(item => item.status === "rework"))
  } else if (ticket.status === "backlog") {
    const label = bamboo ? "派给 Bamboo" : "派工"
    const blocked = dispatchBlock(assignments)
    const action = button("dispatch", (assignments.length ? "重新" : "") + label, "primary")
    if (bamboo) {
      note.append(node("div", "host-info", node("strong", "", "本机 Bamboo 将在以下目录执行"),
        node("code", "", workspace),
        node("p", "", "使用当前模型和本机权限，可能修改文件并产生模型费用。请在 Bamboo 中处理审批。")))
    }
    if (blocked) {
      note.append(node("p", "warning", blocked))
      action.disabled = true
    }
    note.hidden = !note.childElementCount
    if (!note.hidden) action.setAttribute("aria-describedby", note.id)
  } else if (ticket.status === "review") {
    button("rework", "退回返工", "secondary")
    button("accept", "验收通过", "primary")
  }
  detail.querySelector("form").onsubmit = event => {
    event.preventDefault()
    const decision = event.submitter?.value
    if (ticket.status === "backlog" && board.projects) return
    if (!decision || event.submitter.disabled) return
    const path = "tickets/" + encodeURIComponent(ticket.id)
    const version = ticket.version
    if (decision === "dispatch") return submit(detail, path + "/dispatch", { version, hostId })
    const note = event.currentTarget.elements.note.value.trim()
    if (!note && decision === "rework") {
      message(detail.querySelector(".error"), "请填写退回返工的原因。")
      event.currentTarget.elements.note.focus()
      return
    }
    submit(detail, path + "/review", { version, decision, note })
  }
}

function openCreate(isTicket) {
  const form = create.querySelector("form")
  form.reset()
  const fields = form.elements
  fields.goalId.replaceChildren(...(board?.goals ?? []).map(item => new Option(item.title, item.id)))
  if (filter) fields.goalId.value = filter
  fields.goalId.disabled = $("#goal-field").hidden = !isTicket
  const fieldset = create.querySelector("fieldset")
  fieldset.disabled = fieldset.hidden = !isTicket
  $("#create-title").textContent = isTicket ? "新建工单" : "新建目标"
  $("#title-label").textContent = isTicket ? "工单标题" : "目标名称"
  create.querySelector("[type=submit]").textContent = isTicket ? "创建工单" : "创建目标"
  message(create.querySelector(".error"))
  form.onsubmit = event => {
    event.preventDefault()
    const payload = Object.fromEntries(new FormData(form))
    if (!payload.title.trim() || (isTicket && !payload.acceptance.trim())) {
      message(create.querySelector(".error"), "请填写必填内容，不能只输入空格。")
      return
    }
    submit(create, isTicket ? "tickets" : "goals", payload)
  }
  create.showModal()
  fields.title.focus()
}

// Keep an unacknowledged creation in this tab across reloads. Other commands
// already have a ticket version to prevent a replay from creating new work.
let retry = null
function pendingCreation(path, value) {
  const key = path === "projects" ? "dubhive.pendingProject"
    : "dubhive.pendingCreate" + (board.projectId ? "." + board.projectId : "")
  try {
    if (value === undefined) return JSON.parse(sessionStorage.getItem(key))
    if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else sessionStorage.removeItem(key)
  } catch {
    // Storage may be unavailable. In-memory retries still reuse the same ID.
  }
}

async function submit(dialog, path, fields) {
  if (saving || !board) return
  const newProject = path === "projects"
  if (board.projects && !board.projectId && !newProject) return
  const endpoint = board.projectId && !newProject ? "projects/" + encodeURIComponent(board.projectId) + "/" + path : path
  saving = true
  request++
  clearTimeout(timer)
  const key = JSON.stringify([endpoint, fields])
  const persist = dialog === create || newProject
  const controls = document.querySelectorAll("button:enabled, input:enabled, textarea:enabled, select:enabled")
  for (const control of controls) control.disabled = true
  const error = dialog?.querySelector(".error") ?? $("#error")
  let failure
  message(error)
  try {
    if (persist && retry?.key !== key) retry = pendingCreation(path)
    if (retry?.key !== key) retry = { key, id: crypto.randomUUID() }
    if (persist) pendingCreation(path, retry)
    const result = await api(endpoint, { ...fields, operationId: retry.id })
    retry = null
    if (persist) pendingCreation(path, null)
    if (dialog === create) {
      filter = result.goalId ?? result.id
      create.close()
    } else if (dialog === editor) {
      editor.close()
      if (newProject) resetProject(result.id)
    } else if (dialog === detail) {
      reviewVersion = null
      dialog.querySelector("form").reset()
      if (fields.decision === "accept") dialog.scrollTop = 0
    }
  } catch (cause) {
    const uncertain = cause.name === "TimeoutError" || cause.name === "TypeError"
    failure = uncertain ? "未收到回执，请先核对看板。保持内容不变即可安全重试。" : cause.message
    message(error, failure)
  } finally {
    saving = false
    for (const control of controls) control.disabled = false
    const project = projectId
    await refresh()
    if (!dialog && failure && project === projectId) message(error, failure)
  }
}

// Keep only the project switcher while fetching. A slow or failed read must
// never expose the previous project's data or leave its actions enabled.
function resetProject(id) {
  ++request
  clearTimeout(timer)
  projectId = id
  board = retry = activeId = detailState = reviewVersion = null
  filter = ""
  platform.clear()
  for (const dialog of [create, detail, editor]) {
    dialog.close()
    dialog.querySelector("form").reset()
    dialog.querySelector("form").onsubmit = null
    message(dialog.querySelector(".error"))
  }
  for (const target of ["board", "goals", "filter", "content", "dispatch-note", "actions"]) $("#" + target).replaceChildren()
  $("#goal-field select").replaceChildren()
  $("aside").hidden = true
  document.body.classList.add("no-project")
  message($("#error"))
  const url = new URL(location.href)
  url.searchParams.set("project", id)
  history.replaceState(null, "", url)
}

function switchProject(id) {
  if (saving || !id || id === projectId) return
  resetProject(id)
  refresh()
}

async function refresh() {
  if (saving) return
  clearTimeout(timer)
  const current = ++request
  let failed = false
  try {
    const next = await api("board" + (projectId ? "?project=" + encodeURIComponent(projectId) : ""))
    if (current !== request) return
    if (Array.isArray(next.projects)) {
      if ((projectId && projectId !== next.projectId) ||
          (next.projectId && !next.projects.some(project => project.id === next.projectId))) {
        throw new Error("项目响应与当前选择不一致")
      }
      if (!platform) {
        const { createPlatform } = await import("./platform.js")
        if (current !== request) return
        platform = createPlatform({ node, message, time, ticketNumber, submit, switchProject, openTicket })
      }
      projectId = next.projectId
    } else if (platform || (next.host?.id !== "demo" && !(next.host?.id === "bamboo" && next.host.workspace))) {
      throw new Error("执行主机配置不可用")
    }
    board = next
    if (filter && !goal(filter)) filter = ""
    render()
    if (detail.open) {
      const ticket = board.tickets.find(item => item.id === activeId)
      if (ticket) renderDetail(ticket)
      else detail.close()
    }
    message($("#error"))
  } catch {
    if (current !== request) return
    failed = true
    if (!board) message($("#notice"))
    message($("#error"), "未能更新看板，请检查本地服务并刷新。")
  } finally {
    if (current === request && (failed || board?.tickets.some(pending)
      || board?.connections?.some(c => c.status === "pending")
      || board?.schedules?.some(s => s.status === "scheduled"))) {
      timer = setTimeout(refresh, failed ? 4000 : 1000)
    }
  }
}

$("#filter").onchange = event => selectGoal(event.target.value)
$("#new-goal").onclick = $("#first-goal").onclick = () =>
  board.projects && !board.projectId ? platform.newProject() : openCreate(false)
$("#new-ticket").onclick = () => openCreate(true)
$("#refresh").onclick = refresh
for (const dialog of [create, detail, editor]) {
  dialog.oncancel = event => { if (saving) event.preventDefault() }
  for (const close of dialog.querySelectorAll(".close")) close.onclick = () => dialog.close()
}
detail.onclose = () => {
  const origin = [...document.querySelectorAll(".card")].find(button => button.dataset.ticket === activeId)
  origin?.focus()
  activeId = null
}
refresh()
