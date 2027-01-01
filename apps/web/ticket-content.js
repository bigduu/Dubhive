import { markDuplicate } from "./duplicates.js"
import { moveToPlanningLane } from "./dnd.js"
import { dismiss, popup } from "./popup.js"
import { calendar } from "./project-profile.js"
import { inlineText } from "./inline-text.js"
import { receipt } from "./ticket-edit.js"
import { picker } from "./triage-picker.js"
import { button, icon } from "./ui.js"

function update(ctx, ticket, key, label) {
  const command = receipt()
  return (value, after) => ctx.save({
    ...command("tickets/" + encodeURIComponent(ticket.id) + "/edit", { version: ticket.version, [key]: value }),
    success: "已更新" + label, after,
  }, ctx.board.projectId)
}

const fields = {
  title: { label: "工单标题", maxLength: 160, heading: "h1" },
  description: { label: "任务描述", maxLength: 4000, empty: "添加描述…" },
  acceptance: { label: "验收标准", maxLength: 2000, empty: "添加验收标准，填写后可派工或提交人工交付…" },
}

export function ticketContent(ctx, ticket, key) {
  const field = fields[key]
  if (!ticket.canEdit && !ticket[key]) return null
  return inlineText(ctx, {
    ...field, key, value: ticket[key] || "", id: "edit-" + key, className: "issue-" + key,
    saveValue: ticket.canEdit && update(ctx, ticket, key, field.label),
  })
}

export function ticketChoice(ctx, ticket, key, label, options, glyph, searchable = false) {
  const initial = ticket[key] ?? ""
  const save = key === "columnId" ? value => moveToPlanningLane(ctx,ticket,value) : update(ctx, ticket, key, label)
  const field = picker(label, key, options, initial, searchable)
  const input = field.lastChild
  const trigger = field.querySelector("button")
  trigger.id = "change-" + key
  field.querySelector("label").htmlFor = trigger.id
  trigger.prepend(icon(glyph))
  field.onchange = async event => {
    if (event.target !== input) return
    const value = input.value
    input.value = initial
    input.dispatchEvent(new Event("change"))
    if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
    if (key === "columnId" && value === "duplicate") return markDuplicate(ctx,ticket)
    input.disabled = true
    await save(value || null)
    input.disabled = false
  }
  return field
}

export function ticketDate(ctx, ticket, key, label, display) {
  const trigger = button(display || "设置日期", key === "dueDate" && display ? null : "calendar", null, "resource", "change-" + key)
  trigger.setAttribute("aria-label", "更改" + label)
  const save = update(ctx, ticket, key, label)
  const dates = { startDate:ticket.startDate, dueDate:ticket.dueDate, targetDate:ticket.dueDate }
  const menu = calendar(key, dates, label, async next => {
    dismiss()
    trigger.focus()
    if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
    if (next === ticket[key]) return
    trigger.disabled = true
    await save(next)
    trigger.disabled = false
  })
  return popup(trigger,menu,"end")
}
