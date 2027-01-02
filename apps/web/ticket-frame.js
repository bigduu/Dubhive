import { ticketSidebar } from "./ticket-sidebar.js"
import { duplicateBacklinks, markDuplicate } from "./duplicates.js"
import { ticketTags } from "./ticket-fields.js"
import { ticketChoice, ticketDate } from "./ticket-content.js"
import { button, h, hint, icon, stamp, submit, tool } from "./ui.js"
import { executionLocation } from "./execution-location.js"
import { popup, dismiss } from "./popup.js"
import { ticketState } from "./ticket-actions.js"
import { agents } from "./live.js"
import { projectPlan } from "./runs.js"
import { workflow } from "./columns.js"
import { bindings } from "./harnesses.js"
import { code } from "./ticket-code.js"
import { due, ticketDetailState } from "./ticket-display.js"
import { editTicket } from "./ticket-edit.js"
import { receipt } from "./command.js"
import { ticketEdit, ownerOptions, planningColumns } from "./ticket-form.js"
import { priorities, priority } from "./project-display.js"
import { artifactShortcut } from "./artifacts.js"
import { scopeActions, ticketDestination, ticketDestinations, ticketUrl, unscoped } from "./workspace-context.js"
import { picker } from "./picker.js"


function savePersonal(ctx, ticket, action, data, success) {
  if (ctx.guardEditor()) return
  return ctx.save({path:"tickets/" + encodeURIComponent(ticket.id) + "/" + action, data, success})
}

function ticketMenu(ctx, ticket) {
  const action = (title, glyph, run) => button(title, glyph, () => {
    dismiss()
    run()
  }, "nav-link")
  const locate = () => {
    const row = document.querySelector('[data-rail-ticket="' + CSS.escape(ticket.id) + '"]')
    if (!row) return
    ctx.menu(true)
    const branch = row.closest(".branch")
    branch?.querySelector('[aria-expanded="false"]')?.click()
    row.focus({preventScroll:true})
    row.scrollIntoView({block:"nearest"})
  }
  const pin = () => savePersonal(ctx, ticket, "pin", {pinned:!ticket.pinned},
    ticket.pinned ? "已取消固定" : "已固定到侧边栏")
  return popup(tool("工单更多操作", "more", null, "ticket-more"), h("div","",
    ticket.canEdit && action("标记为重复", "copy", () => markDuplicate(ctx,ticket)),
    !ctx.board.user.guest && action(ticket.pinned ? "取消固定" : "固定到侧边栏", "star", pin),
    action("在侧边栏中定位", "target", locate),
    action("在新标签页打开", "expand", () => window.open(ticketUrl(ticket), "_blank", "noopener")),
    action("复制带标题的链接", "copy", async () => {
      try {
        await navigator.clipboard.writeText(code(ticket) + " " + ticket.title + "\n" + ticketUrl(ticket).href)
        ctx.toast("已复制标题和工单链接")
      } catch { ctx.toast("无法写入剪贴板。") }
    })), "end ticket-menu")
}

export function ticketHeader(ctx, ticket, toggle, panelButton) {
  const project = ticketDestination(ctx.board)
  const follow = tool(ticket.subscribed ? "取消订阅" : "订阅工单", "bell",
    () => savePersonal(ctx, ticket, "follow", {subscribed:!ticket.subscribed},
      ticket.subscribed ? "已取消订阅" : "已加入「已订阅」视图"), "follow-ticket")
  follow.setAttribute("aria-pressed",String(!!ticket.subscribed))
  const copy = tool("复制工单链接", "copy", async () => {
    try {
      await navigator.clipboard.writeText(ticketUrl(ticket).href)
      ctx.toast("已复制工单链接")
    } catch {
      ctx.toast("请从地址栏复制工单链接。")
    }
  }, "copy-ticket")
  return [toggle, tool("返回上一页", "back", ctx.goBack, "return-ticket"),
    button(h("span", "truncate", project.name), unscoped(project.id) ? "inbox" : "folder",
      () => ctx.navigate(unscoped(project.id) ? "unfiled" : "overview"), "crumb-project"),
    icon("right"), h("strong", "issue-code", code(ticket)), h("span", "grow"), agents(ctx), !ctx.board.user.guest && follow, copy, ticketMenu(ctx, ticket), panelButton]
}

function confirmMove(ctx, ticket, source, destination) {
  const shared = unscoped(destination.id)
  const command = receipt()
  const blocked = ticket.moveBlocked
  ctx.dialog({
    title: blocked ? "暂时无法移动工单" : "移动工单",
    eyebrow: code(ticket), className:"ticket-move",
    fields:[
      h("strong","",ticket.title),
      h("div","move-scope",h("span","row",icon("folder"),source.name),icon("arrow"),
        h("span","row",icon(shared ? "group" : "folder"),destination.name)),
      blocked ? h("p","row",icon("lock"),blocked) : [
        h("p","",shared ? "移动后，工作空间所有成员都能查看这张工单。" :
          "移动后，只有能访问「" + destination.name + "」的成员和访客能查看这张工单。"),
        hint("保留编号、正文、验收标准、优先级、日期和标签。清除负责人、项目目标和自定义字段。"),
        hint("工单将回到待分配队列，取消原分配建议和排队中的分流。移动不会自动派工。"),
      ],
    ],
    actions:blocked ? [button("知道了",null,ctx.closeModal,"light")] : [submit("确认移动","arrow")],
    authorized: next => scopeActions(next,destination.id)?.dispatch,
    watch:next=>[next.projectId,next.tickets.find(t=>t.id===ticket.id)?.version,
      next.ticketActions?.[ticket.id]?.canMove,next.ticketActions?.[ticket.id]?.moveBlocked,
      ticketDestinations(next).filter(p=>p.id===source.id || p.id===destination.id)],
    onSubmit:blocked ? undefined : () => ({
      ...command("/tickets/"+encodeURIComponent(ticket.id)+"/move",{version:ticket.version,projectId:destination.id}),
      after:ctx.relocateTicket, success:"已移至「"+destination.name+"」，等待重新分配",
    }),
  })
}

function projectPicker(ctx, ticket, source, fallback) {
  if (!ticket.canMove) return fallback
  const projects = ticketDestinations(ctx.board).filter(p => scopeActions(ctx.board,p.id)?.dispatch)
  if (projects.length < 2) return fallback
  const choice = picker("所属项目","moveProjectId",projects.map(p=>[p.id ?? "",p.name]),source.id ?? "",true)
  const select = choice.lastChild
  const trigger = choice.querySelector("button")
  trigger.prepend(icon("folder"))
  trigger.title = ticket.moveBlocked || "移动工单"
  choice.onchange = () => {
    const target = projects.find(p => (p.id ?? "") === select.value)
    // Don't display an expanded audience until the user confirms and the server commits.
    select.value = source.id ?? ""
    select.dispatchEvent(new Event("change"))
    if (target && target.id !== source.id) confirmMove(ctx,ticket,source,target)
  }
  return choice
}

function editLabels(ctx, ticket) {
  const tags = ticketTags(ctx.board, ticket)
  const command = ticketEdit(ticket)
  ctx.dialog({
    title:"编辑标签", eyebrow:code(ticket), fields:[tags.field], actions:[submit("保存标签","check")],
    watch: board => [board.projectId, board.tickets.find(t => t.id === ticket.id)?.version, board.ticketLabels],
    onSubmit: () => command({ labels:tags.values() }, "已更新标签") ?? ctx.closeModal(),
  })
}

export function ticketProperties(ctx, ticket) {
  const { board: b } = ctx
  const shared = unscoped(b.projectId)
  const p = ticketDestination(b)
  const manual = ticket.canEdit && ticket.status === "backlog" && ctx.can("dispatch")
    ? planningColumns(b) : []
  const state = manual.some(c => c.id === ticket.columnId)
    ? ticketChoice(ctx,ticket,"columnId","状态",[...manual.map(c => [c.id,c.name]),["duplicate","标记为重复…"]],"clock")
    : h("span", "row", h("i", "point " + ticket.status), ticketState(b, ticket))
  const goal = b.goals.find(g => g.id === ticket.goalId)
  const current = b.assignments.find(a => a.id === ticket.assignmentId)
  const human = current?.kind === "human"
  const item = (name, value) => h("div", "issue-prop", h("span", "hint", name), value)
  const edit = (name, focus, content) => item(name, ticket.canEdit
    ? button(content, null, () => editTicket(ctx, ticket, { focus }), "resource", "change-" + focus)
    : content)
  const link = (name, glyph, tab, key, id) => {
    const label = h("span", "truncate", name)
    if (b.user.guest && id) return label
    const open = () => {
      if (shared) return tab === "bots" ? ctx.workspaceAgent(id) : ctx.navigate("runtimes")
      return id ? ctx.openResource(tab,key,id) : ctx.navigate(tab)
    }
    return button(label, glyph, open, "resource")
  }
  const assign = () => {
    ctx.closeModal()
    const select = document.querySelector("#ticket-detail [name=botId]")
    if (select?.disabled) document.querySelector("#ticket-detail [name=workflowId]")?.focus()
    else if (select) select.focus()
    else document.querySelector("#dispatch-agent")?.click()
  }
  const canAssign = ticket.canEdit && ticket.acceptance && !ticket.blockedBy?.length && (ctx.can("manage") || bindings(b).size > 0)
  const { eligible, options } = ownerOptions(b,ticket)
  const owner = ticket.canEdit && eligible
    ? item("负责人",ticketChoice(ctx,ticket,"assigneeId","负责人",options,"person",true))
    : edit("负责人","assigneeId",h("span","truncate",ticket.assigneeName || "未指派"))

  // Empty properties stay out of the reading path. Never offer project fields
  // in the workspace queue, or empty controls to a read-only viewer.
  const visible = [], empty = []
  const optional = (value, row) => {
    if (value) visible.push(row)
    else if (ticket.canEdit) empty.push(row)
  }
  optional(ticket.priority && ticket.priority !== "none", item("优先级", ticket.canEdit
    ? ticketChoice(ctx,ticket,"priority","优先级",Object.entries(priorities),"levels")
    : priority(ticket.priority)))
  const date = (key, label, display) => optional(ticket[key],
    item(label, ticket.canEdit ? ticketDate(ctx,ticket,key,label,display) : display))
  date("startDate","开始日期",ticket.startDate)
  date("dueDate","截止日期",due(ticket))
  const labels = h("span",{className:"truncate", title:ticket.labels?.join("，")},ticket.labels?.join("，") || "添加标签")
  optional(ticket.labels?.length, item("标签", ticket.canEdit
    ? button(labels, "tag", () => editLabels(ctx,ticket), "resource", "change-labels") : labels))
  if (!shared) optional(goal, ticket.canEdit ? edit("目标","goalId",h("span","truncate",goal?.title || "关联目标"))
    : goal && item("目标",link(goal.title,"target","goals")))
  for (const f of b.ticketFields || []) {
    const value = ticket.attributes?.[f.id]
    optional(value,edit(f.name,f.id,h("span",{className:"truncate", title:value},value || "设置")))
  }
  const detail = ticketDetailState(ctx,ticket)
  const parent = b.tickets.find(t => t.id === ticket.parentId)
  const children = b.tickets.filter(t => t.parentId === ticket.id)
  const related = (name, target, caption) => item(name,button(h("span","truncate",caption),"doc",
    event => ctx.openTicket({...target,projectId:b.projectId},"board",event),"resource"))
  return ticketSidebar(ctx, {
    properties:[
      item("状态", state), owner,
      item("项目", projectPicker(ctx, ticket, p, shared ? p.name : link(p.name, "folder", "overview"))),
      shared && item("可见范围", "工作空间所有成员"),
    ].filter(Boolean),
    workflow:[
      human ? item("提交人", h("span", "truncate", current.submitterName)) :
        item("智能体", current ? link(current.botName, "bot", "bots","agent",current.botId) : canAssign ?
          button("未分配", "bot", assign, "resource unassigned") : "未分配"),
      current?.squad && item("小队", h("span","truncate",current.squad.name+" · v"+current.squad.revision)),
      b.user.guest ? null : current?.autonomy ? item("交付方式","队长自动拆单") : human ? item("交付方式", "人工交付") :
        item("工作流", button(h("span", "truncate", projectPlan(b, ticket.id)?.name ?? "单个智能体"), "workflow", () => workflow(ctx, ticket.id), "resource", "issue-workflow")),
    ].filter(Boolean),
    planning:[...visible, empty.length > 0 && h("details", { className:"optional-props", open:detail.openPropsAt === ticket.version,
      ontoggle:({ currentTarget }) => {
        if (currentTarget.isConnected) detail.openPropsAt = currentTarget.open ? ticket.version : null
      } },
      h("summary","",icon("plus"),"添加属性"),empty)].filter(Boolean),
    relations:[
      duplicateBacklinks(ctx,ticket),
      parent && related("父工单",parent,code(parent)+" · "+parent.title),
      children.length > 0 && item("子工单",button(children.filter(t => t.status === "accepted").length+" / "+children.length+" 已验收","group",
        () => { ctx.closeModal(); document.querySelector(".ticket-family")?.scrollIntoView({block:"center"}) },"resource")),
    ].filter(Boolean),
    artifacts:[artifactShortcut(ctx,ticket)].filter(Boolean),
    execution:[
      current?.deviceName && item("执行设备", link(current.deviceName, "device", "devices","device",current.deviceId)),
      (current?.machine || current?.git) && item("执行位置", executionLocation(current)),
      current?.harness && item("执行端", current.harness),
      current && item(human ? "提交时间" : "派工时间", stamp(current.createdAt)),
      current?.runAt && item("预约时间", stamp(current.runAt)),
    ].filter(Boolean),
    metadata:[hint("创建于 " + stamp(ticket.createdAt)), hint("更新于 " + stamp(ticket.updatedAt))],
  })
}
