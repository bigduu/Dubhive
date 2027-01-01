import { activeClients } from "./client-groups.js"
import { ticketCode } from "./ticket-code.js"
import { avatar, button, empty, h, hint, icon, select, stamp, tool } from "./ui.js"
import { ticketDestinations, unscoped } from "./workspace-context.js"
import { workflow } from "./columns.js"
import { createGoal } from "./work.js"
import { projectForm, welcome } from "./onboarding.js"
import { collectionPage } from "./view-toolbar.js"
import { tableView } from "./view-table.js"
import { timeline } from "./timeline.js"
import { projectBoard } from "./portfolio.js"
import { states, priorities, phase, priority, lead, projectText, projectField } from "./project-profile.js"

const code = row => ticketCode(row.number)
const progress = ({ accepted, total }) => h("div", "completion",
  h("progress", { value: accepted, max: total || 1, "aria-label": "工单验收进度" }),
  h("span", "", accepted + " / " + total))
export function mark(item) {
  const el = avatar(item, "project-mark")
  el.replaceChildren(icon(unscoped(item.id) ? "inbox" : "cube"))
  return el
}

export function directory(ctx,topbar) {
  const { view,board:b,activate } = ctx
  const v = view.value
  return collectionPage(ctx,topbar,(items,clear,change)=>{
    if (!b.projects.length) return welcome(ctx)
    if (!items.length) return empty("search","没有匹配的项目",null,
      clear && button(view.saved ? "恢复视图筛选" : "清除筛选","refresh",clear))
    if (v.mode==="timeline") return timeline(items,b.profiles,activate,mark)
    if (v.mode==="board" || v.mode==="swimlane") {
      return projectBoard(ctx,items,{ ...v,group:v.boardGroup,closed:view.collapsed },mark)
    }
    return tableView(ctx,items,change,mark)
  })
}

export function inbox({ board: b, openReview }) {
  const projects = new Map(ticketDestinations(b).map(x => [x.id, x]))
  return b.reviews.length ? [h("div", "review-list", b.reviews.map(row => {
    const p = projects.get(row.projectId)
    return h("button", { className: "inbox-row", type: "button", onclick: event => openReview(row, event) },
      h("span", "project-name", mark(p), h("span", "truncate", p.name)),
      h("code", "", code(row)), h("strong", "grow", row.title),
      h("span", "badge", row.pendingReview ? "待审查" : "待验收"),
      h("span", "attachment", icon(row.kind === "human" ? "person" : "bot"), row.botName + " · 第 " + row.generation + " 轮"),
      h("time", "hint", stamp(row.completedAt)), icon("right"))
  }))] : [empty("inbox", "没有待验收的交付", "你有权验收的交付会在这里显示。")]
}

function showTickets({ filters, navigate }, status = "", goalId = "") {
  Object.assign(filters, { status, goalId, query: "" })
  navigate("board")
}

function section(ctx, key, title, body, action, count) {
  const collapsed = ctx.filters.closedSections ??= {}
  const toggle = button([title, count != null && h("small", "", count), icon("right")], null, () => {
    if (content.querySelector("[data-project-editing]")) return ctx.toast("请先保存或取消当前编辑。")
    collapsed[key] = !collapsed[key]
    sync()
  }, "section-switch")
  const content = h("div", "section-content", body)
  function sync() {
    content.hidden = !!collapsed[key]
    toggle.setAttribute("aria-expanded", !content.hidden)
  }
  sync()
  return h("section", "summary-section", h("header", "row", h("h2", "grow", toggle), action), content)
}

function resources(ctx, compact = false) {
  const { board: b, navigate, can } = ctx
  const manage = can("manage")
  const devices = activeClients(b.devices)
  const online = devices.filter(d => d.online)
  const step = (tab, glyph, label, items, empty, count) => button([
    icon(glyph), h("span", "", label), h("span", "truncate grow", items.length
      ? items.slice(0, 2).map(x => x.name ?? x.title).join("、") : manage && empty || "暂无"),
    h("span", "resource-total", count ?? items.length), icon("right")],
  null, () => navigate(tab), "resource")
  return section(ctx, compact ? "panelResources" : "resources", "项目资源",
    h("div", "section-list",
      step("bots", "bot", "智能体", b.bots, "授权智能体"),
      step("skills", "skill", "Skill", [...(b.projectSkills ?? []),...b.devices.filter(d=>!d.revoked && !d.botOnly).flatMap(d=>d.skills)], "授权 Skill"),
      step("devices", "device", "执行设备", devices, "授权运行时", online.length + " / " + devices.length + " 在线"),
      step("knowledge", "book", "知识库", b.knowledge, "添加知识")),
    manage && button("工作空间智能体","right",()=>navigate("agents"),"section-action"))
}

function goals(ctx) {
  const { board: b } = ctx
  const groups = new Map(b.goals.map(g => [g.id, { title: g.title, total: 0, accepted: 0 }]))
  for (const ticket of b.tickets) {
    const id = ticket.goalId || "none"
    if (!groups.has(id)) groups.set(id, { title: "未归类", total: 0, accepted: 0 })
    const group = groups.get(id)
    group.total++
    if (ticket.status === "accepted") group.accepted++
  }
  const counts = b.stats[b.projectId]
  const rows = [...groups].map(([id, group]) => button([
    icon(id === "none" ? "inbox" : group.total && group.total === group.accepted ? "accept" : "flag"),
    h("span", "grow", group.title), progress(group), icon("right")],
  null, () => showTickets(ctx, "", id), "goal-line"))
  return section(ctx, "goals", "项目目标",
    rows.length ? h("div", "section-list", rows) : hint("暂无项目目标"),
    h("div", "row", button(["全部工单", h("span", "", counts.total), icon("right")], null,
      () => showTickets(ctx), "section-action"),
    ctx.can("dispatch") && tool("新建目标", "plus", () => createGoal(ctx), "new-goal")), b.goals.length)
}

function projectName(ctx, compact = false) {
  return h("div", "row project-name", mark(ctx.board.projects.find(p => p.id === ctx.board.projectId)),
    projectText(ctx, "name", compact ? "h2" : "h1"))
}

function nextWork(ctx) {
  const b=ctx.board
  const reviews=b.reviews.filter(row=>row.projectId===b.projectId)
  const todo=b.tickets.filter(row=>row.needsTriage && ctx.can("dispatch"))
  if (reviews.length || todo.length) {
    const items=reviews.length ? reviews : todo
    const text=reviews.length ? (reviews.some(r=>r.pendingReview) ? "审查与验收" : "待我验收") : "待分配"
    return section(ctx,"nextWork",text,h("div","section-list",items.slice(0,3).map(item=>button([
      icon(reviews.length?"accept":"triage"),h("code","hint",code(item)),h("span","grow truncate",item.title),
      reviews.length && h("span","hint truncate",(item.pendingReview ? "审查 · " : "")+item.botName),icon("right")],null,
      e=>ctx.openTicket({id:item.id,projectId:b.projectId},"overview",e),"goal-line"))),
      button([reviews.length ? "查看待验收" : "前往待分配",icon("right")],null,
        ()=>{ if (reviews.length) return showTickets(ctx,"review")
          ctx.filters.triageScope = { project:b.projectId }
          ctx.navigate("triage")
        },"section-action"),items.length)
  }
  if (b.tickets.length || !ctx.can("dispatch")) return null
  return h("section","project-first",h("h3","","创建第一张工单"),
    hint("写下需求，项目成员就能看到。可以先不指派，稍后再分配。"),
    h("div","row",button("新建工单","plus",ctx.newTicket,"light","first-issue"),
      ctx.can("manage") && !b.bots.length && button("授权智能体","bot",()=>ctx.navigate("bots"),"quiet")))
}

function collaboration(ctx) {
  const {board:b,navigate}=ctx
  const lead=b.bots.find(bot=>bot.id===b.leadBotId && bot.canInvoke && !bot.revoked)
  return h("div","project-collaboration",
    button([icon("board"),h("div","grow",h("strong","","工单看板"),hint("项目成员共享 · "+b.tickets.length+" 张工单")),icon("right")],
      null,()=>navigate("board"),"resource"),
    ctx.can("dispatch") && button([icon("chat"),h("div","grow",h("strong","truncate",lead?"和 "+lead.name+" 对话":"项目对话"),
      hint("仅自己可见 · " + (lead ? "首选智能体" : b.bots.some(bot=>bot.canInvoke && !bot.revoked) ? "选择首选智能体" : "暂无可用智能体"))),icon("right")],
      null,()=>navigate("chat"),"resource"))
}

export function overview(ctx) {
  const { board: b } = ctx
  return [h("div", "overview", projectName(ctx),collaboration(ctx),
    section(ctx, "description", "项目概述", projectText(ctx, "overview"),
      h("span", "context-hint", icon("bot"), "派工时可附加")),
    nextWork(ctx), goals(ctx), !b.user.guest && resources(ctx),
    (b.assignments.length || b.activity.length) ? section(ctx, "activity", "最近动态", events(ctx, 3),
      b.assignments.length + b.activity.length > 3 && button(["全部动态", icon("right")], null, () => ctx.navigate("activity"), "section-action")) : null)]
}

function events(ctx, limit) {
  const { board: b } = ctx
  const tickets = new Map(b.tickets.map(t => [t.id, t]))
  const activity = [...b.assignments, ...b.activity.filter(e => tickets.has(e.ticketId)).map(e => ({ ...e, updatedAt: e.createdAt }))]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const messages = { returned: "自动打回返工", handed_off: "已交接", scheduled: "已预约", queued: "等待接单", running: "正在执行", unknown: "需要核对",
    review: "已提交交付", continued: "已续接", stopped: "设备已停止", resolved: "核对结案", accepted: "验收通过", rework: "已退回", cancelled: "已取消", failed: "未执行" }
  const symbols = { returned: "back", accepted: "check", rework: "back", unknown: "warning", failed: "warning", scheduled: "clock", review: "inbox" }
  return activity.length ? h("div", "event-stream", activity.slice(0, limit).map(a => {
    const t = tickets.get(a.ticketId)
    const by = a.actorName ?? a.submitterName ?? a.botName
    const glyph = a.actorName ? a.kind === "comment" ? "chat" : "edit" : a.kind === "human" ? "person" : "bot"
    const detail = a.actorName ? a.kind === "comment" ? "评论　" + a.body : a.body :
      (a.workflow ? a.workflow.steps[a.workflow.index].name : "第 " + a.generation + " 轮") + " · " +
      (a.pendingReview ? "待人工审查" : a.decision === "return" ? "人工打回" :
        a.decision === "approve" ? "审查通过并交接" : messages[a.status])
    return button([
      h("span", "timeline-dot " + (a.status || a.kind), icon(symbols[a.status] || glyph)),
      h("span", "grow", h("strong", "", t.title),
        h("small", "", by + " · " + detail)),
      h("time", { dateTime: a.updatedAt, className: "hint" }, stamp(a.updatedAt))],
    null, event => ctx.openTicket({ projectId: b.projectId, id: t.id }, "activity", event), "activity")
  })) : empty("history","还没有项目动态","工单的变更、评论和验收记录会按时间显示在这里。",
    ctx.can("dispatch") && button("新建工单","plus",ctx.newTicket,"light"))
}

export function activity(ctx) {
  return [h("div", "project-activity", h("h2", "", "执行与验收记录"), events(ctx))]
}

function metrics(ctx) {
  const { stats, projectId, boardColumns, ticketOrder } = ctx.board
  const counts = stats[projectId]
  if (!counts.total) return null
  const percent = Math.round(100 * counts.accepted / counts.total) + "%"
  return section(ctx, "progress", "工单进度", [
    progress(counts), boardColumns.map(({ id, name, stage, hidden }) => {
      const n = ticketOrder[id].ids.length
      if (hidden && !n) return null
      return button([h("i"), h("span", "grow truncate", name), hidden && h("small", "hint", "已隐藏"), h("strong", "", n)],
        null, () => {
          if (hidden) ctx.filters.mode = "list"
          showTickets(ctx, "column:" + id)
        }, "metric " + stage)
    })], h("span", "progress-percent", percent))
}

export function properties(ctx) {
  const { board: b, can, navigate, filters } = ctx
  const manage = can("manage")
  const compact = ctx.tab !== "overview"
  const edit = manage ? tool("编辑项目", "edit", () => projectForm(ctx), "edit-project")
    : h("span", { className: "read-only", title: "仅项目管理员可更改属性" }, icon("lock"), "只读")
  const field = key => projectField(ctx, key)
  const access = manage && button([icon("lock"), h("span", "grow", "成员与权限"), b.grants.length, icon("right")],
    null, () => navigate("access"), "resource")
  const repos = manage && button([icon("git"),h("span","grow","Git 仓库"),b.repositories.length,icon("right")],
    null,()=>navigate("repositories"),"resource","project-git")
  const flow = !b.user.guest && button([icon("workflow"), h("span", "grow", "工作流"), h("span", "truncate flow-name",
      b.workflows.find(f => f.id === b.workflowSettings.defaultId)?.name ?? "单人派工"), icon("right")],
    null, () => workflow(ctx), "resource")
  const aside = h("div", "project-aside")
  if (compact) {
    const extra = h("div", "more-fields", field("priority"), field("startDate"), flow, repos, access)
    const more = button(["更多属性", icon("right")], null, () => {
      filters.moreProperties = !filters.moreProperties
      sync()
    }, "section-action")
    function sync() {
      extra.hidden = !filters.moreProperties
      more.setAttribute("aria-expanded", !extra.hidden)
    }
    sync()
    aside.classList.add("compact")
    aside.append(h("div", "row", projectName(ctx, true), edit),
      h("div", "quick-fields", ["status", "leadId", "targetDate"].map(key => projectField(ctx, key, true)), more),
      extra, h("div", "panel-description", projectText(ctx, "overview"),
        h("small", "", "v" + b.profiles[b.projectId].revision + " · 派工时可附加项目概述")), !b.user.guest && resources(ctx, true), metrics(ctx))
  } else {
    aside.append(section(ctx, "properties", "项目属性",
      [...["status", "priority", "leadId", "startDate", "targetDate"].map(field), flow, repos, access], edit), metrics(ctx))
  }
  return h("aside", "properties", aside)
}
