import { avatar, button, empty, field, h, hint, icon, select, stamp, submit, tool } from "./ui.js"
import { createGoal, createTicket, detail } from "./work.js"
import { timeline } from "./timeline.js"

const states = { planned: "计划中", in_progress: "进行中", paused: "已暂停", completed: "已完成", cancelled: "已取消" }
const priorities = { none: "未设置", urgent: "紧急", high: "高", medium: "中", low: "低" }
const date = value => value ? value.replace(/-/g, ".") : "未设置"
const code = row => "D-" + String(row.number).padStart(3, "0")
const phase = key => h("span", "phase " + key, h("i"), states[key])
const priority = key => h("span", "priority " + key, h("i", "", h("b"), h("b"), h("b")), priorities[key])
const lead = p => p.leadName ? h("span", "lead", avatar({ id: p.leadId, name: p.leadName }),
  h("span", "truncate", p.leadName)) : h("span", "hint", "未指定")
const progress = ({ accepted, total }) => h("div", "completion",
  h("progress", { value: accepted, max: total || 1, "aria-label": "工单验收进度" }),
  h("span", "", accepted + " / " + total))
export function mark(item) {
  const el = avatar(item, "project-mark")
  el.replaceChildren(icon("cube"))
  return el
}

export function projectForm(ctx, create = false) {
  const { board: b, dialog } = ctx
  const project = b.projects.find(x => x.id === b.projectId)
  const p = create ? {} : b.profiles[project.id]
  const start = field("开始日期", "startDate", { type: "date", optional: true, value: p.startDate })
  const end = field("目标日期", "targetDate", { type: "date", optional: true, value: p.targetDate })
  const dates = () => { end.querySelector("input").min = start.querySelector("input").value }
  start.oninput = dates
  dates()
  dialog({
    title: create ? "新建项目" : "编辑项目", wide: true,
    fields: [
      field("项目名称", "name", { value: create ? "" : project.name, maxLength: 100, placeholder: "例如，桌面端发布" }),
      field("项目概述", "overview", { rows: 4, optional: true, maxLength: 4000, value: create ? "" : b.overview,
        placeholder: "写下预期成果、范围和约束。派工时可选择将概述发给 Bot。" }),
      h("div", "form-grid", select("状态", "status", Object.entries(states), p.status),
        select("优先级", "priority", Object.entries(priorities), p.priority), start, end),
      !create && select("项目负责人", "leadId", [["", "暂不指定"], ...b.leadCandidates.map(x => [x.id, x.name])], p.leadId, false),
      hint(create ? "项目默认私有，由你负责。创建后可授权给其他成员和团队。"
        : "负责人和状态用于项目跟踪。修改它们不会改变权限，或启动、暂停现有派工。"),
    ],
    watch: create ? null : next => [next.profiles[project.id].revision, next.leadCandidates],
    actions: [submit(create ? "创建项目" : "保存更改")],
    onSubmit: values => {
      const data = Object.fromEntries(values)
      data.startDate ||= null
      data.targetDate ||= null
      if (!create) Object.assign(data, { revision: p.revision, leadId: data.leadId || null })
      return { path: create ? "/projects" : "profile", data, success: create ? "" : "项目已更新" }
    },
  })
}

function filtersFor(b, query, redraw) {
  const choices = (key, label, rows) => {
    const box = select(label, key, [["", label], ...rows], query[key], false).lastChild
    box.setAttribute("aria-label", label)
    box.onchange = () => { query[key] = box.value; redraw() }
    return box
  }
  const leads = new Map(Object.values(b.profiles).filter(p => p.leadId).map(p => [p.leadId, p.leadName]))
  const search = h("input", { name: "projectSearch", type: "search", placeholder: "搜索项目",
    "aria-label": "搜索项目", value: query.term ?? "", oninput: e => { query.term = e.target.value; redraw() } })
  return h("div", "filters", h("label", "search", icon("search"), search), choices("status", "全部状态", Object.entries(states)),
    choices("priority", "优先级", Object.entries(priorities)), choices("lead", "负责人", [...leads]))
}

export function directory(ctx) {
  const { board: b, activate, filters } = ctx
  const make = () => projectForm(ctx, true)
  if (!b.projects.length) return [h("section", "welcome", icon("hive"), h("h1", "", "创建第一个项目"),
    hint("在这里明确目标、邀请团队，并把工作交给 Bot。"), button("新建项目", "plus", make, "primary", "first-project"))]
  const query = filters.directory ??= {}
  const layout = h("div", "segmented")
  const results = h("div", "directory")
  function row(item) {
    const p = b.profiles[item.id]
    return h("button", { type: "button", className: "project-row", onclick: () => activate(item.id) },
      h("span", "project-name", mark(item), h("strong", "truncate", item.name)),
      phase(p.status), priority(p.priority), lead(p), progress(b.stats[item.id]),
      h("span", "target-date", p.targetDate && icon("calendar"), date(p.targetDate)))
  }
  function draw() {
    const term = query.term?.trim().toLocaleLowerCase()
    const items = b.projects.filter(item => {
      const p = b.profiles[item.id]
      return (!term || item.name.toLocaleLowerCase().includes(term)) && (!query.status || query.status === p.status) &&
        (!query.priority || query.priority === p.priority) && (!query.lead || query.lead === p.leadId)
    })
    for (const el of layout.children) el.setAttribute("aria-pressed", String(el.value === (query.mode ?? "list")))
    if (!items.length) {
      results.replaceChildren(empty("search", "没有匹配的项目", null, button("清除筛选", "refresh", () => {
        filters.directory = { mode: query.mode }
        ctx.redraw()
      })))
    } else if (query.mode === "timeline") {
      results.replaceChildren(timeline(items, b.profiles, activate, mark))
    } else if (query.mode === "board") {
      results.replaceChildren(h("div", "lanes portfolio-lanes", Object.keys(states)
        .filter(key => !query.status || key === query.status).map(key => {
          const lines = items.filter(x => b.profiles[x.id].status === key)
          return h("section", "lane", h("div", "lane-head", phase(key), h("span", "count", String(lines.length))), lines.map(row))
        })))
    } else {
      results.replaceChildren(h("div", "project-table",
        h("div", "project-columns", ["项目名称", "状态", "优先级", "负责人", "验收进度", "目标日期"].map(x => h("span", "", x))),
        items.map(row)))
    }
  }
  for (const [key, label] of [["list", "项目列表"], ["board", "项目看板"], ["timeline", "项目时间线"]]) {
    const btn = tool(label, key, () => { query.mode = key; draw() })
    btn.value = key
    layout.append(btn)
  }
  draw()
  return [h("div", "portfolio-tools", filtersFor(b, query, draw), layout, button("新建项目", "plus", make, "primary", "first-project")), results]
}

export function inbox({ board: b, openReview }) {
  const projects = new Map(b.projects.map(x => [x.id, x]))
  return b.reviews.length ? [h("div", "review-list", b.reviews.map(row => {
    const p = projects.get(row.projectId)
    return h("button", { className: "inbox-row", type: "button", onclick: () => openReview(row) },
      h("span", "project-name", mark(p), h("span", "truncate", p.name)),
      h("code", "", code(row)), h("strong", "grow", row.title),
      h("span", "attachment", icon("bot"), row.botName + " · 第 " + row.generation + " 轮"),
      h("time", "hint", stamp(row.completedAt)), icon("right"))
  }))] : [empty("inbox", "没有待验收的交付", "你有验收权限的项目收到交付后，会在这里显示。")]
}

export function overview(ctx) {
  const { board: b, can, filters, navigate } = ctx
  const p = b.projects.find(x => x.id === b.projectId)
  const profile = b.profiles[p.id]
  const counts = b.stats[p.id]
  const devices = b.devices.filter(d => !d.revoked)
  const bots = b.bots.filter(bot => devices.some(d => d.id === bot.deviceId))
  function scope(status = "", goalId = "") {
    Object.assign(filters, { status, goalId, query: "" })
    navigate("board")
  }
  const activity = b.assignments.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6)
  const messages = { scheduled: "已预约", queued: "等待接单", running: "正在执行", unknown: "需要核对",
    review: "提交了交付", accepted: "验收通过", rework: "已退回", cancelled: "已取消", failed: "未执行" }
  const step = (tab, glyph, text, note) => h("button", { type: "button", className: "resource", onclick: () => navigate(tab) },
    icon(glyph), h("span", "grow", text), h("span", "hint", note), icon("right"))
  const property = (text, value) => h("div", "property", h("span", "hint", text), value)
  const dispatch = can("dispatch")
  const manage = can("manage")
  const next = !devices.length ? ["devices", "连接执行设备", "用本机 CLI 注册工作区，接入 Bamboo ACP。"] :
    !bots.length ? ["bots", "配置项目 Bot", "指定设备、职责和可用能力。"] : null
  return [h("div", "overview",
    h("div", "summary",
      h("div", "row project-name", mark(p), h("h1", "", p.name)),
      b.overview ? h("p", "prose scope", b.overview) : manage ?
        button("补充项目目标与范围", "edit", () => projectForm(ctx), "quiet scope") : hint("暂无项目概述"),
      manage && next && h("div", "setup-next", icon(next[0] === "devices" ? "device" : "bot"),
        h("div", "grow", h("strong", "", next[1]), hint(next[2])),
        button("去设置", "arrow", () => navigate(next[0]), "light")),
      h("section", "summary-section",
        h("div", "row", h("h2", "grow", "项目目标", h("small", "", b.goals.length)),
          dispatch && tool("新建目标", "plus", () => createGoal(ctx), "new-goal")),
        b.goals.map(g => {
          const tickets = b.tickets.filter(t => t.goalId === g.id)
          return h("button", { type: "button", className: "goal-line", onclick: () => scope("", g.id) },
            icon("flag"), h("span", "grow", g.title),
            progress({ total: tickets.length, accepted: tickets.filter(t => t.status === "accepted").length }), icon("right"))
        }), !b.goals.length && hint("还没有目标。你可以将一项交付计划拆分成多个目标。")),
      h("section", "summary-section",
        h("div", "row", h("h2", "grow", "工单进度"), button("全部工单", "arrow", () => scope(), "link")),
        h("div", "metric-row", [["backlog", "待安排"], ["queued", "待执行", "scheduled"], ["running", "进行中", "unknown"],
          ["review", "待验收"], ["accepted", "已验收"]].map(([status, title, extra]) => {
          const n = b.tickets.filter(t => t.status === status || t.status === extra).length
          return h("button", { type: "button", className: "metric " + status, onclick: () => scope(extra ? "lane:" + status : status) },
            h("span", "", h("i"), title), h("strong", "", n))
        }))),
      h("section", "summary-section",
        h("h2", "", "最近交付与执行"),
        activity.length ? activity.map(a => {
          const t = b.tickets.find(t => t.id === a.ticketId)
          return h("button", { type: "button", className: "activity", onclick: () => detail(ctx, t.id) },
            h("span", "timeline-dot " + a.status, icon(a.status === "accepted" ? "check" : "bot")),
            h("span", "grow", h("strong", "", t.title),
              h("small", "", a.botName + " · 第 " + a.generation + " 轮 · " + messages[a.status])),
            h("time", "hint", stamp(a.updatedAt)))
        }) : hint("派工后可在这里查看执行情况和验收记录。"))),
    h("aside", "properties",
      h("div", "row", h("h2", "grow", "项目属性"), manage && tool("编辑项目", "edit", () => projectForm(ctx), "edit-project")),
      property("状态", phase(profile.status)), property("优先级", priority(profile.priority)),
      property("负责人", lead(profile)), property("开始日期", date(profile.startDate)), property("目标日期", date(profile.targetDate)),
      h("div", "rule"), h("h2", "", "验收进度"), progress(counts),
      h("div", "rule"), h("h2", "", "项目资源"),
      step("bots", "bot", "项目 Bot", b.bots.length), step("knowledge", "book", "知识库", b.knowledge.length),
      step("devices", "device", "执行设备", devices.filter(d => d.online).length + " / " + devices.length + " 在线"),
      manage && step("access", "lock", "成员与权限", b.grants.length + " 项授权"),
      dispatch && button("新建工单", "plus", () => createTicket(ctx), "primary", "new-ticket")))]
}
