import { projectChatAgents } from "./harnesses.js"
import { activeClients } from "./client-groups.js"
import { button, empty, h, hint, icon, stamp, tool } from "./ui.js"
import { workflow } from "./columns.js"
import { createGoal } from "./goals.js"
import { mark } from "./project-display.js"
import { projectForm } from "./project-form.js"
import { projectText, projectField } from "./project-profile.js"
import { goalProgress, projectState, showTickets } from "./project-model.js"
import { projectWork } from "./project-work.js"

const progress = ({ accepted, total }) => h("div", "completion",
  h("progress", { value: accepted, max: total || 1, "aria-label": "工单验收进度" }),
  h("span", "", accepted + " / " + total))

function section(ctx, key, title, body, action, count) {
  const collapsed = projectState(ctx).closed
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
      step("devices", "device", "执行设备", devices, "授权执行环境", online.length + " / " + devices.length + " 在线"),
      step("knowledge", "book", "知识库", b.knowledge, "添加知识")),
    manage && button("工作空间智能体","right",()=>navigate("agents"),"section-action"))
}

function goals(ctx) {
  const { board: b } = ctx
  const rows = goalProgress(b).map(group => button([
    icon(group.id == null ? "inbox" : group.total && group.total === group.accepted ? "accept" : "flag"),
    h("span", "grow", group.title), progress(group), icon("right")],
  null, () => showTickets(ctx, "", group.id ?? "none"), "goal-line"))
  return section(ctx, "goals", "项目目标",
    rows.length ? h("div", "section-list", rows) : hint("暂无项目目标"),
    h("div", "row", button(["全部工单", h("span", "", b.tickets.length), icon("right")], null,
      () => showTickets(ctx), "section-action"),
    ctx.can("dispatch") && tool("新建目标", "plus", () => createGoal(ctx), "new-goal")), b.goals.length)
}

function projectName(ctx, compact = false) {
  return h("div", "row project-name", mark(ctx.board.projects.find(p => p.id === ctx.board.projectId)),
    projectText(ctx, "name", compact ? "h2" : "h1"))
}

function collaboration(ctx) {
  if (!ctx.can("dispatch")) return null
  const {board:b} = ctx
  const agents = projectChatAgents(b)
  const lead = agents.find(agent=>agent.id===b.leadBotId)
  const recent = b.chats.filter(row=>!row.archived).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]
  const available = !!agents.length
  const label = available ? lead ? "和 "+lead.name+" 对话" : "选择智能体" : "查看项目智能体"
  return h("section","project-collaboration",
    h("div","row",icon("chat"),h("strong","","项目对话"),h("small","hint grow","仅自己可见"),
      button(label,"right",()=>available ? lead ? ctx.openChat(lead.id) : ctx.navigate("chat") : ctx.navigate("bots"),"quiet truncate")),
    recent ? button([h("span","grow truncate",recent.title), h("small","truncate",recent.botName),icon("right")],null,()=>{
      ctx.filters.resumeChat=recent.id
      ctx.navigate("chat")
    },"recent-private") : hint(available ? "私下讨论项目，确认分享后再转为工单。" :
      ctx.can("manage") ? "为项目授权智能体，开始私人对话。" : "请联系项目管理员授权可对话的智能体。"))
}

export function overview(ctx) {
  const { board: b } = ctx
  return [h("div", "overview",projectName(ctx),
    h("div","project-intro-text",projectText(ctx,"overview")),
    collaboration(ctx),projectWork(ctx),goals(ctx), !b.user.guest && resources(ctx),
    (b.assignments.length || b.activity.length) ? section(ctx, "activity", "最近动态", events(ctx, 3),
      b.assignments.length + b.activity.length > 3 && button(["全部动态", icon("right")], null, () => ctx.navigate("activity"), "section-action")) : null)]
}

export function chatPanel(ctx) {
  const state = projectState(ctx)
  const tabs = ["工单","概览"].map((text,index)=>{
    const active = !!state.chatOverview===!!index
    const tab = button(text+(index ? "" : " "+ctx.board.tickets.length),index ? "doc" : "tasks",()=>{
      if (ctx.guardEditor()) return
      state.chatOverview=!!index
      ctx.redraw()
    },"quiet")
    tab.setAttribute("aria-pressed",String(active))
    return tab
  })
  return h("aside","properties chat-project-panel",
    h("header","side-head",tabs,h("span","grow"),button("动态","history",()=>ctx.navigate("activity"),"quiet")),
    state.chatOverview ? properties(ctx).firstChild : projectWork(ctx,true))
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
      if (!n) return null
      return button([h("i"), h("span", "grow truncate", name), hidden && h("small", "hint", "已隐藏"), h("strong", "", n)],
        null, () => {
          if (hidden) ctx.filters.mode = "list"
          showTickets(ctx, "column:" + id)
        }, "metric " + stage)
    })], h("span", "progress-percent", percent))
}

export function properties(ctx) {
  const { board: b, can, navigate } = ctx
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
    const state = projectState(ctx)
    const extra = h("div", "more-fields", field("priority"), field("startDate"), flow, repos, access)
    const more = button(["更多属性", icon("right")], null, () => {
      state.moreProperties = !state.moreProperties
      sync()
    }, "section-action")
    function sync() {
      extra.hidden = !state.moreProperties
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
