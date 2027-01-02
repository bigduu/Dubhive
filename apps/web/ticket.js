import { ticketSidebar } from "./ticket-sidebar.js"
import { duplicateBacklinks, duplicateBanner, markDuplicate } from "./duplicates.js"
import { ticketTags } from "./ticket-fields.js"
import { batchChildren } from "./ticket-children.js"
import { ticketChoice, ticketContent, ticketDate } from "./ticket-content.js"
import { workspaceTicket } from "./ticket-entry.js"
import { button, h, hint, icon, stamp, submit, tool } from "./ui.js"
import { executionLocation } from "./execution-location.js"
import { popup, dismiss } from "./popup.js"
import { ticketState, ticketActions } from "./work.js"
import { agents } from "./live.js"
import { projectPlan } from "./runs.js"
import { workflow } from "./columns.js"
import { bindings } from "./harnesses.js"
import { code, due, editTicket, receipt } from "./ticket-edit.js"
import { priorities, priority } from "./project-profile.js"
import { ticketActivity } from "./ticket-activity.js"
import { artifactShortcut, ticketArtifacts } from "./artifacts.js"
import { squadOrigin } from "./squad.js"
import { ticketWait } from "./ticket-wait.js"
import { scopeActions, ticketDestination, ticketDestinations, ticketUrl, unscoped } from "./workspace-context.js"
import { picker } from "./triage-picker.js"

export { ticketUrl }
export const issueCode = code

function savePersonal(ctx, ticket, action, data, success) {
  if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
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
        await navigator.clipboard.writeText(issueCode(ticket) + " " + ticket.title + "\n" + ticketUrl(ticket).href)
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
    icon("right"), h("strong", "issue-code", issueCode(ticket)), h("span", "grow"), agents(ctx), !ctx.board.user.guest && follow, copy, ticketMenu(ctx, ticket), panelButton]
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
    watch:next=>[next.projectId,next.tickets.find(t=>t.id===ticket.id)?.version,
      next.ticketActions?.[ticket.id]?.canMove,next.ticketActions?.[ticket.id]?.moveBlocked,
      scopeActions(next,destination.id)?.dispatch,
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
  const command = receipt()
  ctx.dialog({
    title:"编辑标签", eyebrow:code(ticket), fields:[tags.field], actions:[submit("保存标签","check")],
    watch: board => [board.projectId, board.tickets.find(t => t.id === ticket.id)?.version, board.ticketLabels],
    onSubmit() {
      const labels = tags.values()
      if (JSON.stringify(labels) === JSON.stringify(ticket.labels ?? [])) return ctx.closeModal()
      return { ...command("tickets/" + encodeURIComponent(ticket.id) + "/edit", { version:ticket.version, labels }),
        success:"已更新标签" }
    },
  })
}

export function ticketProperties(ctx, ticket) {
  const { board: b } = ctx
  const shared = unscoped(b.projectId)
  const p = ticketDestination(b)
  const manual = ticket.canEdit && ticket.status === "backlog" && ctx.can("dispatch")
    ? b.boardColumns.filter(c => c.stage === "backlog" && !c.hidden) : []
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
  const owners = (b.members || []).map(person => [person.id,person.name])
  const eligible = !ticket.assigneeId || owners.some(([id]) => id === ticket.assigneeId)
  const owner = ticket.canEdit && eligible
    ? item("负责人", ticketChoice(ctx,ticket,"assigneeId","负责人",[
        ["", ticket.assigneeId || ticket.needsTriage ? "未指派 · 待分配" : "未指派"], ...owners,
      ],"person",true))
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
  const detail = document.querySelector("#ticket-detail")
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
    planning:[...visible, empty.length > 0 && h("details", { className:"optional-props", open:detail?.openProps,
      ontoggle:event => { if (detail) detail.openProps = event.currentTarget.open } },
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

function family(ctx,ticket) {
  const parent=ctx.board.tickets.find(t=>t.id===ticket.parentId)
  const squad=ctx.board.assignments.find(a=>a.id===ticket.assignmentId)?.autonomy
  const canAdd = ticket.status !== "duplicate" && ctx.can("dispatch")
  const children=ctx.board.tickets.filter(t=>t.parentId===ticket.id && !squad?.childIds.includes(t.id))
  const link=t=>button([h("span","point "+t.status),h("code","",code(t)),h("span","truncate",t.title)],null,
    event=>ctx.openTicket({...t,projectId:ctx.board.projectId},"board",event),"related-ticket")
  const collapsed = ctx.filters.collapsedChildren ??= new Set()
  const list = h("div", {className:"child-list",hidden:collapsed.has(ticket.id)}, children.map(t => {
    const row = link(t)
    if (t.assigneeName) row.append(h("small", "truncate", t.assigneeName))
    row.append(h("small","truncate",ticketState(ctx.board,t)))
    return row
  }))
  const toggle = button([icon("right"), squad ? "其他子工单（不参与汇总）" : "子工单",
    h("span","hint",children.filter(t => t.status === "accepted").length + " / " + children.length)], null, () => {
    list.hidden = !list.hidden
    if (list.hidden) collapsed.add(ticket.id)
    else collapsed.delete(ticket.id)
    toggle.setAttribute("aria-expanded", String(!list.hidden))
  }, "quiet child-toggle")
  toggle.setAttribute("aria-expanded", String(!list.hidden))
  return h("div","ticket-family",
    parent && h("div","row",h("span","hint","父工单"),link(parent),
      ticket.canEdit && tool("设置父工单","edit",()=>editTicket(ctx,ticket,{focus:"parentId"}))),
    squadOrigin(ctx.board,ticket,parent),
    (children.length>0 || canAdd) && h("div","row",
      children.length>0 && toggle,
      canAdd && button("添加子工单","plus",()=>workspaceTicket(ctx,ctx.board.projectId,
        {parentId:ticket.id,goalId:ticket.goalId||""}),"quiet","add-child-ticket"),
      canAdd && button("批量添加","stack",()=>batchChildren(ctx,ticket),"quiet","add-children")),
    children.length>0 && list)
}
export function ticketPage(ctx, ticket) {
  const config = ticketActions(ctx, ticket.id, undefined, { page:true })
  const key = JSON.stringify([ctx.board.projectId, ticket.id, ctx.board.permissions, config.watch(ctx.board)],
    (name, value) => name === "progress" ? undefined : value)
  const previous = document.querySelector("#ticket-detail")
  if (previous?.key === key) {
    const chip = previous.querySelector(".issue-fields > .ticket-attributes .ticket-due")
    if (chip && previous.day !== ctx.board.calendarDay) chip.replaceWith(due(ticket))
    previous.day = ctx.board.calendarDay
    previous.querySelector("#ticket-wait")?.replaceWith(ticketWait(ctx, ticket))
    previous.querySelector(".duplicate-banner")?.replaceWith(duplicateBanner(ctx,ticket))
    previous.querySelector(".ticket-family")?.replaceWith(family(ctx,ticket))
    previous.querySelector("#ticket-artifacts")?.sync(ctx, ticket)
    previous.syncActivity(ctx.board)
    config.sync(ctx, previous)
    return previous
  }
  const fail = h("p", { className: "error", role: "alert", hidden: true })
  const fields = h("fieldset", "", duplicateBanner(ctx,ticket), ticketContent(ctx,ticket,"title"),
    !unscoped(ctx.board.projectId) && ticketWait(ctx, ticket),
    h("section", "issue-fields", config.fields, family(ctx,ticket), ticketArtifacts(ctx, ticket)),
    h("footer", { className: "issue-actions", hidden: !config.actions.length },
      fail, h("div", "actions", config.actions)))
  const form = h("form", { id: "ticket-detail", key }, fields)
  form.day = ctx.board.calendarDay
  form.onsubmit = event => {
    event.preventDefault()
    if (fields.disabled || form.threads?.open) return
    if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
    try {
      const command = config.onSubmit(new FormData(form), event.submitter?.value, form)
      if (command) ctx.submitCommand({ ...command, reopen: undefined }, fail, fields)
    } catch (err) {
      fail.hidden = false
      fail.textContent = err.message
    }
  }
  config.init?.(form)
  ticketActivity(ctx, ticket, form, previous)
  config.threads?.(form, previous)
  return form
}
