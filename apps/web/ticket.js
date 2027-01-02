import { duplicateBanner } from "./duplicates.js"
import { batchChildren } from "./ticket-children.js"
import { ticketContent } from "./ticket-content.js"
import { workspaceTicket } from "./ticket-entry.js"
import { button, h, icon, tool } from "./ui.js"
import { bindCommandForm, formError } from "./form-kit.js"
import { ticketState, ticketActions } from "./ticket-actions.js"
import { code } from "./ticket-code.js"
import { due, ticketDetailState } from "./ticket-display.js"
import { editTicket } from "./ticket-edit.js"
import { ticketActivity } from "./ticket-activity.js"
import { ticketArtifacts } from "./artifacts.js"
import { squadOrigin } from "./squad.js"
import { ticketWait } from "./ticket-wait.js"
import { unscoped } from "./workspace-context.js"

function family(ctx,ticket) {
  const parent=ctx.board.tickets.find(t=>t.id===ticket.parentId)
  const squad=ctx.board.assignments.find(a=>a.id===ticket.assignmentId)?.autonomy
  const canAdd = ticket.status !== "duplicate" && ctx.can("dispatch")
  const children=ctx.board.tickets.filter(t=>t.parentId===ticket.id && !squad?.childIds.includes(t.id))
  const link=t=>button([h("span","point "+t.status),h("code","",code(t)),h("span","truncate",t.title)],null,
    event=>ctx.openTicket({...t,projectId:ctx.board.projectId},"board",event),"related-ticket")
  const state = ticketDetailState(ctx,ticket)
  const list = h("div", {className:"child-list",hidden:state.collapsed}, children.map(t => {
    const row = link(t)
    if (t.assigneeName) row.append(h("small", "truncate", t.assigneeName))
    row.append(h("small","truncate",ticketState(ctx.board,t)))
    return row
  }))
  const toggle = button([icon("right"), squad ? "其他子工单（不参与汇总）" : "子工单",
    h("span","hint",children.filter(t => t.status === "accepted").length + " / " + children.length)], null, () => {
    list.hidden = !list.hidden
    state.collapsed = list.hidden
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
      canAdd && button("批量添加","stack",()=>batchChildren(ctx,ticket,state),"quiet","add-children")),
    children.length>0 && list)
}
export function ticketPage(ctx, ticket) {
  const config = ticketActions(ctx, ticket.id, undefined, { page:true })
  const key = JSON.stringify([ticketDetailState(ctx,ticket).scope, ctx.board.permissions, config.watch(ctx.board)],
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
  const fail = formError()
  const fields = h("fieldset", "", duplicateBanner(ctx,ticket), ticketContent(ctx,ticket,"title"),
    !unscoped(ctx.board.projectId) && ticketWait(ctx, ticket),
    h("section", "issue-fields", config.fields, family(ctx,ticket), ticketArtifacts(ctx, ticket)),
    h("footer", { className: "issue-actions", hidden: !config.actions.length },
      fail, h("div", "actions", config.actions)))
  const form = h("form", { id: "ticket-detail", key }, fields)
  form.day = ctx.board.calendarDay
  bindCommandForm(form, { fields, fail, onSubmit:config.onSubmit,
    blocked: () => form.threads?.open || ctx.guardEditor(),
    mutate:command => ctx.submitCommand({ ...command, reopen:undefined }, fail, fields),
  })
  config.init?.(form)
  ticketActivity(ctx, ticket, form, previous)
  config.threads?.(form, previous)
  return form
}
