import { avatar, button, h, hint, icon, stamp } from "./ui.js"

function events(board, id) {
  const rows = (board.activity ?? []).filter(row => row.ticketId === id)
  for (const item of board.assignments) {
    if (item.ticketId !== id) continue
    const add = (createdAt, action, glyph, actorName) => {
      if (createdAt) rows.push({ createdAt, body: action, glyph, actorName, item })
    }
    if (item.kind === "human") add(item.createdAt, "提交了人工交付", "person", item.submitterName)
    else {
      add(item.createdAt, item.runAt ? "已预约" : item.instruction ? "收到追加指令" : "收到派工", "bot", item.botName)
      add(item.startedAt, "开始执行", "pulse", item.botName)
      add(item.completedAt, item.status === "returned" ? "打回返工" : "提交了交付", "doc", item.botName)
      if (item.stopRequest) add(item.stopRequest.at, "请求停止执行", "history", item.stopRequest.by)
      if (item.resolution) add(item.resolution.at, "核对并结束本轮", "check", item.resolution.by)
      if (item.stoppedAt) add(item.stoppedAt, "已确认停止", "history", item.deviceName)
      const result = { failed: "未执行", cancelled: "已取消派工", unknown: "等待核对" }
      if (result[item.status]) add(item.updatedAt, result[item.status], "history", item.botName)
    }
    if (item.decision) {
      const accept = item.decision === "accept"
      add(item.reviewedAt, accept ? "验收通过" : "退回返工", accept ? "check" : "back", item.reviewer)
    }
  }
  return rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}

function entry(form, row) {
  const comment = row.kind === "comment"
  const jump = () => {
    const delivery = form.querySelector('[data-assignment="' + CSS.escape(row.item.id) + '"]')
    if (!delivery) return
    for (let node = delivery.parentElement; node && node !== form; node = node.parentElement) {
      if (node.tagName === "DETAILS") node.open = true
    }
    delivery.focus({ preventScroll: true })
    delivery.scrollIntoView({ block: "center" })
  }
  return h("li", { className: "activity-entry", "data-kind": row.kind || "assignment" },
    comment ? avatar({ id: row.actorId, name: row.actorName })
      : h("span", "activity-mark", icon(row.glyph || (row.kind === "created" ? "plus" : "edit"))),
    h("div", "activity-content",
      h("div", "activity-info", h("strong", "", row.actorName), !comment && row.body,
        row.item && button("第 " + row.item.generation + " 轮", "arrow", jump, "quiet"),
        h("time", { dateTime: row.createdAt, title: new Date(row.createdAt).toLocaleString() }, stamp(row.createdAt))),
      comment && h("p", "prose", row.body)))
}

function composer(ctx, ticket, form, state) {
  const error = h("p", { className: "error", role: "alert", hidden: true })
  const input = h("textarea", { name: "body", maxLength: 4000, rows: 2, value: state.draft,
    placeholder: "添加评论…", "aria-label": "工单评论" })
  const submit = button("发送评论", "send", post, "primary", "post-comment")
  const confirm = button("确认当前版本", "check", () => {
    state.version = ticket.version
    state.operationId = null
    update()
  }, "light")
  const stale = h("div", "row", hint("工单已更新，请核对后再发送。"), confirm)
  function update() {
    stale.hidden = !state.draft || state.version === ticket.version
    submit.disabled = !stale.hidden || !input.value.trim()
  }
  function post() {
    if (submit.disabled || form.querySelector("fieldset").disabled) return
    state.operationId ||= crypto.randomUUID()
    ctx.submitCommand({
      path: "tickets/" + encodeURIComponent(ticket.id) + "/comment",
      data: { operationId: state.operationId, version: ticket.version, body: input.value.trim() },
      after() {
        input.value = ""
        input.oninput()
      },
    }, error, form.querySelector("fieldset"))
  }
  input.oninput = () => {
    if (!state.draft) state.version = ticket.version
    state.draft = input.value
    state.operationId = null
    update()
  }
  input.onkeydown = event => {
    if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      post()
    }
  }
  update()
  return h("div", { id: "ticket-comment" }, input, stale, error,
    h("div", "row", hint("⌘ / Ctrl + Enter 发送"), submit))
}

// Keep the editor mounted on incoming comments. Drafts survive work status
// changes only for this user and ticket, and require explicit reconfirmation.
export function ticketActivity(ctx, ticket, form, previous) {
  const scope = [ctx.board.user.id, ctx.board.projectId, ticket.id].join("/")
  const state = form.feed = previous?.feed?.scope === scope ? previous.feed : { scope, draft: "" }
  const rows = h("ol", "activity-rows")
  const all = button("全部", null, () => filter(false), "quiet")
  const comments = button("评论", null, () => filter(true), "quiet", "filter-comments")
  const more = button("显示更早动态", "history", () => { state.expanded = true; draw() }, "quiet")
  const section = h("section", { id: "ticket-activity", "aria-label": "工单动态" },
    h("div", "row", h("h3", "grow", "动态"), h("div", "activity-toggle", all, comments)),
    more, rows, ticket.canComment && composer(ctx, ticket, form, state))
  form.querySelector(".issue-fields").append(section)
  let entries, signature
  function filter(value) {
    state.comments = value
    state.expanded = false
    draw()
  }
  function draw() {
    const discussion = entries.filter(row => row.kind === "comment")
    const visible = state.comments ? discussion : entries
    all.setAttribute("aria-pressed", String(!state.comments))
    comments.setAttribute("aria-pressed", String(!!state.comments))
    comments.textContent = "评论 " + discussion.length
    more.hidden = state.expanded || visible.length <= 8
    const lines = more.hidden ? visible : visible.slice(-8)
    rows.replaceChildren(...(lines.length ? lines.map(row => entry(form, row))
      : [h("li", "hint", state.comments ? "还没有评论" : "暂无动态")]))
  }
  form.syncActivity = board => {
    const ids = (board.activity ?? []).filter(row => row.ticketId === ticket.id).map(row => row.id).join("/")
    if (signature === ids) return
    signature = ids
    entries = events(board, ticket.id)
    draw()
  }
  form.syncActivity(ctx.board)
}
