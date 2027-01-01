import { button, executionLocation, h, hint, icon, stamp, tool } from "./ui.js"
import { ticketState, ticketActions } from "./work.js"
import { agents } from "./live.js"
import { projectPlan } from "./runs.js"
import { workflow } from "./columns.js"
import { bindings } from "./harnesses.js"
import { code, due, editTicket } from "./ticket-edit.js"
import { priority } from "./project-profile.js"
import { ticketActivity } from "./ticket-activity.js"

export const issueCode = code

export function ticketUrl(row) {
  const url = new URL(location.href)
  url.search = new URLSearchParams({ project: row.projectId, view: "ticket", ticket: row.id })
  return url
}

export function ticketHeader(ctx, ticket, toggle, panelButton) {
  const project = ctx.board.projects.find(p => p.id === ctx.board.projectId)
  const copy = tool("复制工单链接", "copy", async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      ctx.toast("已复制工单链接")
    } catch {
      ctx.toast("请从地址栏复制工单链接。")
    }
  }, "copy-ticket")
  return [toggle, tool("返回上一页", "back", ctx.goBack, "return-ticket"),
    button(h("span", "truncate", project.name), "folder", () => ctx.navigate("overview"), "crumb-project"),
    icon("right"), h("strong", "issue-code", issueCode(ticket)), h("span", "grow"), agents(ctx), copy, panelButton]
}

export function ticketProperties(ctx, ticket) {
  const { board: b } = ctx
  const p = b.projects.find(p => p.id === b.projectId)
  const goal = b.goals.find(g => g.id === ticket.goalId)
  const current = b.assignments.find(a => a.id === ticket.assignmentId)
  const human = current?.kind === "human"
  const item = (name, value) => h("div", "issue-prop", h("span", "hint", name), value)
  const edit = (name, focus, content) => item(name, ticket.canEdit
    ? button(content, null, () => editTicket(ctx, ticket, { focus }), "resource", "change-" + focus)
    : content)
  const link = (name, glyph, tab) => button(h("span", "truncate", name), glyph, () => ctx.navigate(tab), "resource")
  const assign = () => {
    ctx.closeModal()
    const select = document.querySelector("#ticket-detail [name=botId]")
    if (select?.disabled) document.querySelector("#ticket-detail [name=workflowId]")?.focus()
    else if (select) select.focus()
    else document.querySelector("#dispatch-agent")?.click()
  }
  const canAssign = ticket.canEdit && ticket.acceptance && !ticket.blockedBy?.length && (ctx.can("manage") || bindings(b).size > 0)
  return h("aside", "properties issue-side",
    h("h2", "", "属性"),
    item("状态", h("span", "row", h("i", "point " + ticket.status), ticketState(b, ticket))),
    edit("负责人", "assigneeId", h("span", "truncate", ticket.assigneeName || "未指派")),
    edit("优先级", "priority", priority(ticket.priority || "none")),
    edit("截止日期", "dueDate", due(ticket) ?? "未设置"),
    human ? item("提交人", h("span", "truncate", current.submitterName)) :
    item("智能体", current ? link(current.botName, "bot", "bots") : canAssign ?
      button("未分配", "bot", assign, "resource unassigned")
      : "未分配"),
    item("项目", link(p.name, "folder", "overview")),
    human ? item("交付方式", "人工交付") :
      item("工作流", button(h("span", "truncate", projectPlan(b, ticket.id)?.name ?? (ticket.status === "backlog" ? "跟随项目" : "单个智能体")), "workflow", () => workflow(ctx, ticket.id), "resource", "issue-workflow")),
    ticket.canEdit ? edit("目标", "goalId", h("span", "truncate", goal?.title || "未归类"))
      : item("目标", goal ? link(goal.title, "target", "goals") : "未归类"),
    current?.deviceName && item("执行设备", link(current.deviceName, "device", "devices")),
    (current?.machine || current?.git) && item("执行位置", executionLocation(current)),
    current?.harness && item("执行端", current.harness),
    current && item(human ? "提交时间" : "派工时间", stamp(current.createdAt)),
    current?.runAt && item("预约时间", stamp(current.runAt)),
    h("div", "rule"), hint("创建于 " + stamp(ticket.createdAt)), hint("更新于 " + stamp(ticket.updatedAt)))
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
    previous.syncActivity(ctx.board)
    config.sync(ctx, previous)
    return previous
  }
  const fail = h("p", { className: "error", role: "alert", hidden: true })
  const fields = h("fieldset", "", h("h1", "", ticket.title),
    h("section", "issue-fields", config.fields),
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
