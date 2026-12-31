const $ = selector => document.querySelector(selector)
const kinds = { bamboo: "Bamboo 原生", acp: "ACP", demo: "本地模拟" }
const states = {
  connected: "已连接", pending: "检测中", offline: "离线",
  scheduled: "已预约", dispatched: "已派工", cancelled: "已取消", failed: "派工失败",
}
const panels = {
  connections: ["执行端连接", "选择本机客户端已配置的执行端。Bamboo 使用原生连接，Kimi、Codex 等可通过 ACP 接入。"],
  bots: ["项目 Bot", "每个 Bot 绑定一个执行端。派工时可以选择 Bot，并附上本项目的知识条目。"],
  knowledge: ["项目知识库", "记录项目约定、业务背景和交付要求。仅勾选的条目会随工单发送。"],
  schedules: ["派工调度", "打开待派工工单，选择 Bot 并指定执行时间。以下时间均以本机时区显示。"],
}
const kind = connection => kinds[connection?.kind] ?? "未知执行端"
const endpoint = connection => connection ? connection.name + " · " + kind(connection) : "连接不可用"

export function createPlatform({ node, message, time, ticketNumber, submit, switchProject, openTicket }) {
  const editor = $("#editor")
  const search = $("#knowledge-search")
  const items = $("#panel-items")
  let board
  let view = "board"
  let signature
  const connection = id => board.connections.find(item => item.id === id)
  const project = () => board.projects.find(item => item.id === board.projectId)

  function action(label, click, style = "secondary") {
    const button = node("button", style, label)
    button.type = "button"
    button.onclick = click
    return button
  }

  function field(label, name, value = "", rows = 0) {
    const control = node(rows ? "textarea" : "input")
    control.name = name
    control.required = true
    control.maxLength = { name: 100, title: 160, instructions: 4000, content: 12000 }[name]
    control.value = value
    if (rows) control.rows = rows
    return node("label", "", label, control)
  }

  function edit(title, save, fields, path, extra = {}) {
    const form = editor.querySelector("form")
    $("#editor-title").textContent = title
    $("#editor-fields").replaceChildren(...fields)
    editor.querySelector("[type=submit]").textContent = save
    message(editor.querySelector(".error"))
    form.onsubmit = event => {
      event.preventDefault()
      const payload = { ...Object.fromEntries(new FormData(form)), ...extra }
      submit(editor, path, payload)
    }
    editor.showModal()
    form.querySelector("input, textarea, select").focus()
  }

  const newProject = () => edit("新建项目空间", "创建项目", [
    field("项目名称", "name"),
    node("p", "editor-hint", "系统会为项目创建独立的工作区，目标、Bot 和知识均保存在本项目。"),
  ], "projects")
  $("#new-project").onclick = newProject
  $("#rename-project").onclick = () => edit("重命名项目", "保存名称", [
    field("项目名称", "name", project().name),
    node("p", "editor-hint", "修改名称不会移动项目工作区。"),
  ], "rename")
  $("#project-select").onchange = event => switchProject(event.target.value)

  function newBot() {
    const select = node("select")
    select.name = "connectionId"
    select.required = true
    select.append(new Option("选择已连接的执行端", ""))
    for (const item of board.connections.filter(c => c.status === "connected")) {
      select.append(new Option(endpoint(item), item.id))
    }
    edit("新建 Bot", "创建 Bot", [
      field("Bot 名称", "name"), node("label", "", "执行端", select),
      field("工作指令", "instructions", "", 5),
    ], "bots")
  }

  function knowledge(entry) {
    edit(entry ? "编辑知识" : "添加知识", "保存知识", [
      field("知识标题", "title", entry?.title),
      field("正文", "content", entry?.content, 9),
    ], "knowledge", entry ? { id: entry.id } : {})
  }

  function row(title, description, status, control) {
    const heading = node("div", "item-title", title)
    if (status) heading.append(node("span", "badge " + status, states[status]))
    const item = node("article", "project-item", node("div", "item-body", heading, description))
    if (control) item.append(control)
    items.append(item)
    return item
  }

  function listConnections() {
    const all = new Map(board.availableConnections.map(c => [c.id, c]))
    for (const item of board.connections) all.set(item.id, item)
    for (const item of all.values()) {
      const connect = action(item.status ? "重新检测" : "连接",
        () => submit(null, "connections", { connectionId: item.id }))
      connect.dataset.connection = item.id
      connect.disabled = item.status === "pending"
      row(item.name, node("p", "", kind(item), item.detail ? " · " + item.detail : ""), item.status, connect)
    }
    if (!all.size) items.append(node("p", "empty", "暂无可用执行端。请在本机客户端配置后刷新。"))
  }

  function listBots() {
    for (const bot of board.bots) {
      const target = connection(bot.connectionId)
      row(bot.name, node("div", "", node("p", "caption", endpoint(target)), node("p", "excerpt", bot.instructions)),
        target?.status ?? "offline")
    }
    if (!board.bots.length) items.append(node("p", "empty", "还没有 Bot。先连接执行端，再为 Bot 设置工作指令。"))
  }

  function listKnowledge() {
    const term = search.value.trim().toLocaleLowerCase()
    for (const entry of board.knowledge) {
      if (![entry.title, entry.content].some(value => value.toLocaleLowerCase().includes(term))) continue
      const content = node("details", "", node("summary", "", "查看正文"), node("p", "", entry.content))
      const edit = action("编辑", () => knowledge(entry))
      edit.dataset.knowledge = entry.id
      row(entry.title, content, null, edit)
    }
    if (!items.childElementCount) items.append(node("p", "empty", term ? "没有匹配的知识条目" : "添加第一条项目知识。"))
  }

  function listSchedules() {
    const sorted = [...board.schedules].sort((a, b) => {
      if ((a.status === "scheduled") !== (b.status === "scheduled")) return a.status === "scheduled" ? -1 : 1
      return (a.status === "scheduled" ? 1 : -1) * (Date.parse(a.runAt) - Date.parse(b.runAt))
    })
    for (const item of sorted) {
      const ticket = board.tickets.find(t => t.id === item.ticketId)
      const bot = board.bots.find(b => b.id === item.botId)
      const title = ticket ? action(ticketNumber(ticket) + " · " + ticket.title,
        () => { selectView("board"); openTicket(ticket) }, "ticket-link") : "工单不可用"
      const info = node("div", "", node("p", "", time(item.runAt), " · " + (bot?.name ?? "Bot 不可用"),
        " · " + kind(connection(bot?.connectionId))))
      if (item.error) info.append(node("p", "warning", item.error))
      const cancel = item.status === "scheduled"
        ? action("取消调度", () => submit(null, "schedules/" + encodeURIComponent(item.id) + "/cancel", {})) : null
      row(title, info, item.status, cancel).dataset.schedule = item.id
    }
    if (!sorted.length) items.append(node("p", "empty", "还没有调度记录。"))
  }

  function setAction(label, click) {
    const button = $("#panel-action")
    message(button, label)
    button.onclick = click
  }

  function renderPanel() {
    const active = view !== "board"
    $("#board-area").hidden = active
    $("#project-panel").hidden = !active
    for (const button of $("#views").children) button.setAttribute("aria-pressed", String(button.dataset.view === view))
    if (!active) return
    const next = JSON.stringify([view, search.value, board[view], view === "bots" && board.connections,
      view === "connections" && board.availableConnections, view === "schedules" && [board.bots, board.connections, board.tickets]])
    if (signature === next) return
    signature = next
    const [title, intro] = panels[view]
    $("#panel-title").textContent = title
    $("#panel-intro").textContent = intro
    search.hidden = view !== "knowledge"
    items.replaceChildren()
    setAction("")
    if (view === "connections") listConnections()
    if (view === "bots") {
      if (board.connections.some(item => item.status === "connected")) setAction("新建 Bot", newBot)
      else setAction("连接执行端", () => selectView("connections"))
      listBots()
    }
    if (view === "knowledge") {
      setAction("添加知识", () => knowledge())
      listKnowledge()
    }
    if (view === "schedules") listSchedules()
  }

  function selectView(name) {
    view = name
    renderPanel()
  }
  for (const button of $("#views").children) button.onclick = () => selectView(button.dataset.view)
  search.oninput = renderPanel

  function clear() {
    view = "board"
    signature = undefined
    board = undefined
    search.value = ""
    items.replaceChildren()
    $("#editor-fields").replaceChildren()
    $("#project-path").textContent = ""
    $("#views").hidden = $("#project-panel").hidden = $("#board-area").hidden = true
    $("#new-project").hidden = true
    $("#rename-project").hidden = true
  }

  function render(next) {
    board = next
    const current = project()
    $("#project-bar").hidden = !board.projects.length
    $("#new-project").hidden = false
    const select = $("#project-select")
    const options = board.projects.map(item => new Option(item.name, item.id))
    if (!current) options.unshift(new Option("选择项目", ""))
    if (select.value !== (current?.id ?? "") || options.length !== select.length ||
        options.some((item, i) => item.value !== select.options[i].value || item.text !== select.options[i].text)) {
      select.replaceChildren(...options)
      select.value = current?.id ?? ""
    }
    $("#project-path").textContent = current?.workspace ?? ""
    $("#rename-project").hidden = $("#views").hidden = !current
    $("#host").hidden = true
    $("#welcome h2").textContent = current ? "从一个项目目标开始" : "创建你的第一个项目空间"
    $("#welcome p").textContent = current
      ? "先把目标拆成工单，再选择 Bot 派工，最后按交付证据验收。"
      : "系统会创建独立工作区，在这里管理目标、Bot、知识和调度。"
    $("#first-goal").lastChild.textContent = current ? "新建目标" : "新建项目"
    renderPanel()
  }

  function dispatch(ticket, draft, busy, previous) {
    const detail = $("#detail")
    const box = $("#dispatch-note")
    const actions = $("#actions")
    box.hidden = false
    const queued = board.schedules.find(s => s.ticketId === ticket.id && s.status === "scheduled")
    if (queued) {
      const bot = board.bots.find(b => b.id === queued.botId)
      box.append(node("div", "host-info", node("strong", "", "已预约派工 · ", time(queued.runAt)),
        node("p", "", (bot?.name ?? "Bot 不可用") + " · " + endpoint(connection(bot?.connectionId)))))
      actions.append(action("取消调度", () =>
        submit(detail, "schedules/" + encodeURIComponent(queued.id) + "/cancel", {})))
      return
    }
    const bots = board.bots.filter(bot => connection(bot.connectionId)?.status === "connected")
    if (!bots.length) {
      const connected = board.connections.some(c => c.status === "connected")
      box.append(node("p", "warning", connected ? "先为项目创建一个可执行的 Bot。" : "派工前需要连接本机执行端。"))
      actions.append(action(connected ? "配置 Bot" : "连接执行端", () => {
        detail.close()
        selectView(connected ? "bots" : "connections")
      }, "primary"))
      return
    }
    const target = node("select")
    target.name = "botId"
    target.append(new Option("选择 Bot 和执行端", ""))
    for (const bot of bots) target.append(new Option(bot.name + " · " + endpoint(connection(bot.connectionId)), bot.id))
    target.value = draft.get("botId") || ""
    if (!target.value) target.value = ""
    box.append(node("label", "", "执行 Bot", target))
    if (board.knowledge.length) {
      const entries = node("fieldset", "attach", node("legend", "", "附加知识（选填，最多 8 条、合计 24 KB）"))
      const selected = draft.getAll("knowledgeIds")
      for (const item of board.knowledge) {
        const check = node("input")
        check.type = "checkbox"
        check.name = "knowledgeIds"
        check.value = item.id
        check.checked = selected.includes(item.id)
        entries.append(node("label", "choice", check, item.title))
      }
      box.append(entries)
    }
    const scheduled = node("input")
    scheduled.type = "checkbox"
    scheduled.id = "schedule-enabled"
    scheduled.name = "scheduled"
    scheduled.checked = draft.has("scheduled")
    const date = node("input")
    date.type = "datetime-local"
    date.name = "runAt"
    date.step = "1"
    date.value = draft.get("runAt") || ""
    const when = node("label", "", "执行时间（本机时区）", date)
    const info = node("div", "host-info")
    box.append(node("label", "choice", scheduled, "指定时间派工"), when, info)
    if (busy) box.append(node("p", "warning", ticketNumber(busy) + " 正在占用工作区。请稍后再派工，或指定时间预约。"))
    const send = action("", () => {
      const data = new FormData(detail.querySelector("form"))
      const command = { version: ticket.version, botId: target.value, knowledgeIds: data.getAll("knowledgeIds") }
      if (scheduled.checked) {
        const at = new Date(date.value)
        if (!(at.getTime() > Date.now())) {
          message(detail.querySelector(".error"), "请指定晚于当前时间的执行时间。")
          date.focus()
          return
        }
        command.runAt = at.toISOString()
      }
      submit(detail, "tickets/" + encodeURIComponent(ticket.id) + (scheduled.checked ? "/schedule" : "/dispatch"), command)
    }, "primary")
    send.id = "dispatch-project"
    send.setAttribute("aria-describedby", box.id)
    actions.append(send)
    function update() {
      const bot = bots.find(bot => bot.id === target.value)
      const host = connection(bot?.connectionId)
      const demo = host?.kind === "demo"
      when.hidden = !scheduled.checked
      date.disabled = !scheduled.checked
      send.disabled = !host || (!!busy && !scheduled.checked)
      send.textContent = (scheduled.checked ? "预约" : "") + (!host ? "派工" : demo ? "模拟派工" : "真实派工")
      info.hidden = !host
      if (!host) return
      info.replaceChildren(node("strong", "", endpoint(host)), node("code", "", project().workspace),
        node("p", "", demo ? "仅模拟流程，不执行任务或改动文件。"
          : "将把工单和勾选的知识交给真实执行端，可能修改工作区文件并产生费用。请在执行端处理审批。"))
      if (scheduled.checked) info.append(node("p", "", "预约后将使用此刻勾选的知识内容。"))
      if (!demo && previous) {
        const changed = bot.id !== previous.botId
        const summary = new TextEncoder().encode(previous.result.summary).byteLength <= 16000
        info.append(node("div", "warning", changed ? "已切换 Bot。将向「" + bot.name + "」发送" : "将附上",
          "第 " + previous.generation + " 轮的退回意见", summary ? "和交付正文（不超过 16 KB）。" : "。该轮正文超过 16 KB，不会附带。"))
      }
    }
    target.onchange = scheduled.onchange = update
    update()
  }

  return { render, clear, newProject, selectView, dispatch }
}
