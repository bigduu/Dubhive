import { priority } from "./project-display.js"
import { deadline } from "./deadline.js"
import { h, icon } from "./ui.js"

// Collections sort by ticket status only. Run history also includes intermediate outcomes.
export const ticketPhases = {
  backlog: "待办", queued: "排队中", scheduled: "已预约", running: "进行中",
  unknown: "待核对", review: "待验收", accepted: "已验收", duplicate: "重复",
}
export const phases = {
  ...ticketPhases, waiting: "等待子单验收", handed_off: "已交接", returned: "自动打回", continued: "已继续",
  rework: "已退回", failed: "未执行", cancelled: "已取消", stopped: "已停止", resolved: "已核对",
}

export function due(ticket) {
  const result = deadline(ticket.dueDate, ticket.status)
  return result && h("time", { className: "ticket-due " + result.tone, dateTime: ticket.dueDate, title: ticket.dueDate },
    icon("calendar"), result.label)
}

export function attributes(ticket) {
  const important = ticket.priority && ticket.priority !== "none"
  const blocked = ticket.blockedBy?.length
  if (!important && !ticket.assigneeName && !ticket.dueDate && !blocked && !ticket.needsTriage) return null
  return h("div", "ticket-attributes",
    important && priority(ticket.priority), due(ticket),
    ticket.needsTriage && h("span", "triage-mark", icon("triage"), "待分配"),
    !!blocked && h("span", { className: "ticket-blocked", title: "等待 " + blocked + " 张前置工单通过验收" }, icon("lock"), String(blocked)),
    ticket.assigneeName && h("span", { className: "ticket-owner", title: "负责人 · " + ticket.assigneeName },
      icon("person"), h("span", "truncate", ticket.assigneeName)))
}

export function ticketDetailState({ board, filters }, ticket) {
  const scope = JSON.stringify([board.user.id,board.projectId,ticket.id])
  if (filters.ticketDetail?.scope !== scope) filters.ticketDetail = { scope, collapsed:false, openPropsAt:null }
  return filters.ticketDetail
}
