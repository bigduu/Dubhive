import { contextParams } from "./workspace-context.js"
import { button, h, hint, icon } from "./ui.js"
import { popup } from "./popup.js"

const kinds = { read: "读取", edit: "编辑", delete: "删除", move: "移动", search: "搜索", execute: "执行命令",
  fetch: "获取资料", switch_mode: "切换模式", other: "调用工具" }
const outcomes = { pending: "等待中", in_progress: "进行中", completed: "已完成", failed: "失败" }
const at = date => new Date(date).toLocaleTimeString("zh-CN", { hour12: false })
const eventLabel = e => e.type === "message" ? "智能体输出" : (kinds[e.name] || "调用工具") + " · " + outcomes[e.status]
function clock(started) {
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(started)) / 1000))
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].slice(sec < 3600 ? 1 : 0)
    .map(value => String(value).padStart(2, "0")).join(":")
}
const timer = started => h("time", { "data-since": started }, clock(started))
setInterval(() => {
  for (const el of document.querySelectorAll("[data-since]")) el.textContent = clock(el.dataset.since)
}, 1000)

function feed(host, progress) {
  const key = String(progress?.seq ?? 0)
  if (host.dataset.seq === key) return
  host.dataset.seq = key
  const events = progress?.events ?? []
  if (host.classList.contains("brief-progress")) {
    const last = events.at(-1)
    host.textContent = last ? eventLabel(last) : "等待首次输出"
    return
  }
  const old = host.querySelector(".output-preview")
  const follow = !old || old.scrollHeight - old.clientHeight - old.scrollTop < 16
  const log = h("div", "event-lines", events.map(e => h("div", "event-line",
    icon(e.type === "message" ? "doc" : "pulse"), h("span", "grow", eventLabel(e)), h("time", "", at(e.at)))))
  const preview = h("div", "prose output-preview", progress?.preview)
  host.replaceChildren(log)
  if (progress?.preview) {
    host.append(preview)
    preview.scrollTop = follow ? preview.scrollHeight : old.scrollTop
  }
  if (!events.length) host.append(hint("等待智能体首次输出…"))
}

export function execution(item) {
  const running = item.status === "running"
  if (!running && !item.progress?.events.length) return null
  const output = h("div", { "data-progress": item.id })
  feed(output, item.progress)
  if (!running) return h("details", "event-history", h("summary", "", "本轮活动 · " + item.progress.events.length), output)
  return h("section", "execution",
    h("div", "row", h("i", "live-dot"), h("strong", "grow", "实时运行"),
      h("small", { className: "feed-state" }, connected ? "实时" : "同步中"), timer(item.startedAt)),
    output)
}

export function liveCard(item) {
  const brief = h("span", { "data-progress": item.id, className: "brief-progress truncate" })
  feed(brief, item.progress)
  return h("span", "live-card", h("i", "live-dot"), brief, timer(item.startedAt))
}

export function agents(ctx) {
  const { board: b } = ctx
  const running = b.assignments.filter(a => a.status === "running")
  if (!running.length) return null
  const tasks = new Map(b.tickets.map(t => [t.id, t]))
  const count = new Set(running.map(a => a.botId)).size
  const trigger = button([h("i", "live-dot"), count + " 个智能体运行中", icon("chevron")], null, null, "run-trigger")
  const panel = h("div", "agents-active", h("strong", "", "正在运行 · " + running.length),
    running.map(a => {
      const title = tasks.get(a.ticketId)?.title
      const row = h("div", "grow", h("strong", "truncate", a.botName), h("span", "truncate", title), liveCard(a))
      return button([row, icon("right")], "bot", event => ctx.openTicket({ projectId: b.projectId, id: a.ticketId }, "board", event), "active-run")
    }))
  return popup(trigger, panel, "end agent-pop")
}

let stream, key, connected = false
function signal(value) {
  connected = value
  for (const el of document.querySelectorAll(".feed-state")) el.textContent = value ? "实时" : "轮询同步"
}
export function disconnect() {
  stream?.close()
  key = stream = null
  signal(false)
}

export function updateFeeds(board) {
  if (board.view) return
  const sources = new Map(board.assignments.map(item => [item.id, item.progress]))
  for (const host of document.querySelectorAll("[data-progress]")) {
    const data = sources.get(host.dataset.progress)
    if (data && data.seq > Number(host.dataset.seq ?? -1)) feed(host, data)
  }
}

// The board poll remains the recovery path. Progress updates patch only the
// relevant live regions, preserving the editor, scroll position and drag target.
export function subscribe(current, refresh) {
  const b = current()
  if (!b?.user || (b.user.guest && !b.projectId) || !window.EventSource) return disconnect()
  const params = new URLSearchParams(contextParams(b.projectId))
  if (b.view) params.set("view","changes")
  const scope = b.user.id + "/" + params
  if (key === scope) return
  disconnect()
  key = scope
  const source = stream = new EventSource("/api/events?" + params)
  source.onopen = () => { if (stream === source) signal(true) }
  source.onerror = () => { if (stream === source) signal(false) }
  source.addEventListener("revoked", () => {
    if (stream !== source) return
    disconnect()
    refresh()
  })
  source.addEventListener("change", () => { if (source === stream) refresh() })
  source.addEventListener("progress", e => {
    const board = current()
    if (source !== stream || board?.projectId !== b.projectId) return
    const rows = JSON.parse(e.data)
    for (const row of rows) {
      const a = board.assignments.find(item => item.id === row.id && item.status === "running")
      if (!a) continue
      if (row.progress && row.progress.seq > (a.progress?.seq || 0)) a.progress = row.progress
    }
    updateFeeds(board)
  })
}
