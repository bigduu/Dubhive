import { button, executionLocation, h, hint, icon, stamp, tool } from "./ui.js"
import { ticketState, ticketActions } from "./work.js"
import { agents } from "./live.js"
import { projectPlan } from "./runs.js"
import { workflow } from "./columns.js"
import { bindings } from "./harnesses.js"
import { code, due, editTicket } from "./ticket-edit.js"
import { priority } from "./project-profile.js"
import { ticketActivity } from "./ticket-activity.js"
import { artifactShortcut, ticketArtifacts } from "./artifacts.js"
import { squadOrigin } from "./squad.js"
import { ticketWait } from "./ticket-wait.js"
import { ticketDestination, unscoped } from "./workspace-context.js"

export { ticketUrl } from "./workspace-context.js"
export const issueCode = code

export function ticketHeader(ctx, ticket, toggle, panelButton) {
  const project = ticketDestination(ctx.board)
  const follow = tool(ticket.subscribed?"取消订阅":"订阅工单","bell",()=>ctx.save({
    path:"tickets/"+encodeURIComponent(ticket.id)+"/follow",data:{subscribed:!ticket.subscribed},
    success:ticket.subscribed?"已取消订阅":"已加入「已订阅」视图",
  }),"follow-ticket")
  follow.setAttribute("aria-pressed",String(!!ticket.subscribed))
  const copy = tool("复制工单链接", "copy", async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      ctx.toast("已复制工单链接")
    } catch {
      ctx.toast("请从地址栏复制工单链接。")
    }
  }, "copy-ticket")
  return [toggle, tool("返回上一页", "back", ctx.goBack, "return-ticket"),
    button(h("span", "truncate", project.name), "folder", () => ctx.navigate(unscoped(project.id) ? "issues" : "overview"), "crumb-project"),
    icon("right"), h("strong", "issue-code", issueCode(ticket)), h("span", "grow"), !unscoped(project.id) && agents(ctx), follow, copy, panelButton]
}

export function ticketProperties(ctx, ticket) {
  const { board: b } = ctx
  const shared = unscoped(b.projectId)
  const p = ticketDestination(b)
  const goal = b.goals.find(g => g.id === ticket.goalId)
  const current = b.assignments.find(a => a.id === ticket.assignmentId)
  const human = current?.kind === "human"
  const item = (name, value) => h("div", "issue-prop", h("span", "hint", name), value)
  const edit = (name, focus, content) => item(name, ticket.canEdit
    ? button(content, null, () => editTicket(ctx, ticket, { focus }), "resource", "change-" + focus)
    : content)
  const link = (name, glyph, tab, key, id) => button(h("span", "truncate", name), glyph,
    () => id ? ctx.openResource(tab,key,id) : ctx.navigate(tab), "resource")
  const assign = () => {
    ctx.closeModal()
    const select = document.querySelector("#ticket-detail [name=botId]")
    if (select?.disabled) document.querySelector("#ticket-detail [name=workflowId]")?.focus()
    else if (select) select.focus()
    else document.querySelector("#dispatch-agent")?.click()
  }
  const canAssign = !shared && ticket.canEdit && ticket.acceptance && !ticket.blockedBy?.length && (ctx.can("manage") || bindings(b).size > 0)
  return h("aside", "properties issue-side",
    h("h2", "", "属性"),
    item("状态", h("span", "row", h("i", "point " + ticket.status), ticketState(b, ticket))),
    edit("负责人", "assigneeId", h("span", "truncate", ticket.assigneeName || "未指派")),
    edit("优先级", "priority", priority(ticket.priority || "none")),
    edit("开始日期", "startDate", ticket.startDate || "未设置"),
    edit("截止日期", "dueDate", due(ticket) ?? "未设置"),
    edit("标签", "labels", h("span", { className:"truncate", title:ticket.labels?.join("，") }, ticket.labels?.join("，") || (ticket.canEdit?"添加标签":"无"))),
    human ? item("提交人", h("span", "truncate", current.submitterName)) :
    !shared && item("智能体", current ? link(current.botName, "bot", "bots","agent",current.botId) : canAssign ?
      button("未分配", "bot", assign, "resource unassigned")
      : "未分配"),
    item("项目", shared ? p.name : link(p.name, "folder", "overview")),
    shared && item("可见范围", "工作空间所有成员"),
    (b.ticketFields || []).map(f=>edit(f.name,f.id,h("span",{className:"truncate", title:ticket.attributes?.[f.id]}, ticket.attributes?.[f.id] || "未设置"))),
    artifactShortcut(ctx, ticket),
    current?.squad ? item("小队", h("span","truncate",current.squad.name+" · v"+current.squad.revision)) : null,
    current?.autonomy ? item("交付方式","队长自动拆单") : human ? item("交付方式", "人工交付") :
      !shared && item("工作流", button(h("span", "truncate", projectPlan(b, ticket.id)?.name ?? (ticket.status === "backlog" ? "跟随项目" : "单个智能体")), "workflow", () => workflow(ctx, ticket.id), "resource", "issue-workflow")),
    shared ? null : ticket.canEdit ? edit("目标", "goalId", h("span", "truncate", goal?.title || "未归类"))
      : item("目标", goal ? link(goal.title, "target", "goals") : "未归类"),
    current?.deviceName && item("执行设备", link(current.deviceName, "device", "devices","device",current.deviceId)),
    (current?.machine || current?.git) && item("执行位置", executionLocation(current)),
    current?.harness && item("执行端", current.harness),
    current && item(human ? "提交时间" : "派工时间", stamp(current.createdAt)),
    current?.runAt && item("预约时间", stamp(current.runAt)),
    h("div", "rule"), hint("创建于 " + stamp(ticket.createdAt)), hint("更新于 " + stamp(ticket.updatedAt)))
}

function family(ctx,ticket) {
  const parent=ctx.board.tickets.find(t=>t.id===ticket.parentId)
  const squad=ctx.board.assignments.find(a=>a.id===ticket.assignmentId)?.autonomy
  const children=ctx.board.tickets.filter(t=>t.parentId===ticket.id && !squad?.childIds.includes(t.id))
  const link=t=>button([h("span","point "+t.status),h("code","",code(t)),h("span","truncate",t.title)],null,
    event=>ctx.openTicket({...t,projectId:ctx.board.projectId},"board",event),"related-ticket")
  return h("div","ticket-family",
    (parent || ticket.canEdit) && h("div","row",h("span","hint","父工单"),parent && link(parent),
      ticket.canEdit && tool("设置父工单","edit",()=>editTicket(ctx,ticket,{focus:"parentId"}))),
    squadOrigin(ctx.board,ticket,parent),
    (children.length>0 || ctx.can("dispatch")) && h("div","row",h("span","hint",squad?"其他子工单（不参与汇总）":"子工单"),
      children.length>0 && h("span","hint",children.filter(t=>t.status==="accepted").length+" / "+children.length),
      ctx.can("dispatch") && tool("新建子工单","plus",()=>editTicket(ctx,null,{parentId:ticket.id,goalId:ticket.goalId||""}),"add-child-ticket")),
    children.map(link))
}
export function ticketPage(ctx, ticket) {
  const config = ticketActions(ctx, ticket.id)
  const key = JSON.stringify([ctx.board.projectId, ticket.id, ctx.board.permissions, config.watch(ctx.board)],
    (name, value) => name === "progress" ? undefined : value)
  const previous = document.querySelector("#ticket-detail")
  if (previous?.key === key) {
    const chip = previous.querySelector(".issue-fields > .ticket-attributes .ticket-due")
    if (chip && previous.day !== ctx.board.calendarDay) chip.replaceWith(due(ticket))
    previous.day = ctx.board.calendarDay
    previous.querySelector("#ticket-wait")?.replaceWith(ticketWait(ctx, ticket))
    previous.querySelector(".ticket-family")?.replaceWith(family(ctx,ticket))
    previous.querySelector("#ticket-artifacts")?.sync(ctx, ticket)
    previous.syncActivity(ctx.board)
    config.sync(ctx, previous)
    return previous
  }
  const fail = h("p", { className: "error", role: "alert", hidden: true })
  const fields = h("fieldset", "", h("h1", "", ticket.title),
    !unscoped(ctx.board.projectId) && ticketWait(ctx, ticket),
    h("section", "issue-fields", config.fields),
    family(ctx,ticket),
    ticketArtifacts(ctx, ticket),
    h("footer", { className: "issue-actions", hidden: !config.actions.length },
      fail, h("div", "actions", config.actions)))
  const form = h("form", { id: "ticket-detail", key }, fields)
  form.day = ctx.board.calendarDay
  form.onsubmit = event => {
    event.preventDefault()
    if (fields.disabled || form.threads?.open) return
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
