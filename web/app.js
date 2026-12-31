const $ = selector => document.querySelector(selector)
const create = $("#create")
const detail = $("#detail")
const statuses = {
  backlog: "待派工", queued: "排队中", running: "执行中",
  review: "待验收", accepted: "已验收", rework: "已退回",
}
const events = {
  "ticket.created": "创建工单", "assignment.queued": "提交派工",
  "assignment.running": "开始执行", "assignment.submitted": "提交交付证据",
  "ticket.accepted": "验收通过", "ticket.rework": "退回返工",
}
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" })
let board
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
const ticketNumber = ticket => "D-" + String(board.tickets.indexOf(ticket) + 1).padStart(3, "0")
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
  if (last?.warning) button.append(node("span", "warning", last.warning))
  button.dataset.ticket = ticket.id
  button.onclick = () => {
    activeId = ticket.id
    reviewVersion = null
    detail.querySelector("form").reset()
    message(detail.querySelector(".error"))
    renderDetail(ticket)
    detail.showModal()
    detail.scrollTop = 0
  }
  return button
}

function render() {
  const focus = document.activeElement.dataset
  renderHost()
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
  const host = hostId === "bamboo" ? "Bamboo 本机执行" : "主机 demo · 本地模拟执行"
  const article = node("article", "",
    node("div", "row", node("strong", "", "第 " + generation + " 轮"), node("span", "status " + status, statuses[status])),
    node("p", "caption", host + " · ", time(assignment.createdAt)))
  if (warning) article.append(node("p", "warning", warning))
  if (hostId === "bamboo" && pending(assignment)) {
    article.append(node("p", "", "请在 Bamboo 中查看进度并处理审批。"))
  }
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
  if (ticket.status === "review") reviewVersion = ticket.version
  const assignments = rounds(ticket.id)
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
    ...(assignments.length ? assignments.map(evidence) : [node("p", "", bamboo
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
  if (ticket.status === "backlog") {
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
const pendingCreate = "dubhive.pendingCreate"
let retry = null
try { retry = JSON.parse(sessionStorage.getItem(pendingCreate)) } catch {}
function rememberCreation(value) {
  try {
    if (value) sessionStorage.setItem(pendingCreate, JSON.stringify(value))
    else sessionStorage.removeItem(pendingCreate)
  } catch {
    // Storage may be unavailable. In-memory retries still reuse the same ID.
  }
}

async function submit(dialog, path, fields) {
  if (saving) return
  saving = true
  request++
  clearTimeout(timer)
  const key = JSON.stringify([path, fields])
  const setBusy = value => dialog.querySelectorAll("button, input, textarea, select").forEach(control => {
    if (!control.parentElement.hidden) control.disabled = value
  })
  const error = dialog.querySelector(".error")
  setBusy(true)
  message(error)
  try {
    if (retry?.key !== key) retry = { key, id: crypto.randomUUID() }
    if (dialog === create) rememberCreation(retry)
    const result = await api(path, { ...fields, operationId: retry.id })
    retry = null
    if (dialog === create) {
      rememberCreation(null)
      filter = result.goalId ?? result.id
      create.close()
    } else {
      reviewVersion = null
      dialog.querySelector("form").reset()
    }
  } catch (cause) {
    const uncertain = cause.name === "TimeoutError" || cause.name === "TypeError"
    message(error, uncertain ? "未收到回执，请先核对看板。保持内容不变即可安全重试。" : cause.message)
  } finally {
    saving = false
    setBusy(false)
    await refresh()
  }
}

async function refresh() {
  if (saving) return
  clearTimeout(timer)
  const current = ++request
  let failed = false
  try {
    const next = await api("board")
    if (current !== request) return
    if (next.host?.id !== "demo" && !(next.host?.id === "bamboo" && next.host.workspace)) {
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
    if (current === request && (failed || board?.tickets.some(pending))) {
      timer = setTimeout(refresh, failed ? 4000 : 1000)
    }
  }
}

$("#filter").onchange = event => selectGoal(event.target.value)
$("#new-goal").onclick = $("#first-goal").onclick = () => openCreate(false)
$("#new-ticket").onclick = () => openCreate(true)
$("#refresh").onclick = refresh
for (const dialog of [create, detail]) {
  dialog.oncancel = event => { if (saving) event.preventDefault() }
  for (const close of dialog.querySelectorAll(".close")) close.onclick = () => dialog.close()
}
detail.onclose = () => {
  const origin = [...document.querySelectorAll(".card")].find(button => button.dataset.ticket === activeId)
  origin?.focus()
  activeId = null
}
refresh()
