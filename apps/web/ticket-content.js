import { markDuplicate } from "./duplicates.js"
import { moveToPlanningLane } from "./dnd.js"
import { dismiss, popup } from "./popup.js"
import { calendar } from "./form-kit.js"
import { inlineText } from "./inline-text.js"
import { textFields, ticketEdit } from "./ticket-form.js"
import { picker } from "./picker.js"
import { button, icon } from "./ui.js"

function update(ctx, ticket, key, label) {
  const edit = ticketEdit(ticket)
  return (value, after) => {
    const command = edit({ [key]:value }, "已更新" + label)
    return command && ctx.save({ ...command, after })
  }
}

export function ticketContent(ctx, ticket, key) {
  const field = textFields[key]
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
    if (ctx.guardEditor()) return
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
  const range = key === "startDate" ? { max:ticket.dueDate } : { min:ticket.startDate }
  const menu = calendar(key, label, { value:ticket[key], ...range }, async next => {
    dismiss()
    trigger.focus()
    if (ctx.guardEditor()) return
    if (next === ticket[key]) return
    trigger.disabled = true
    await save(next)
    trigger.disabled = false
  })
  return popup(trigger,menu,"end")
}
