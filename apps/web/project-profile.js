import { inlineText } from "./inline-text.js"
import { button, h, icon } from "./ui.js"
import { dismiss, popup } from "./popup.js"
import { profileCommand } from "./project-model.js"
import { fieldMenu, fieldNames } from "./project-form.js"
import { phase, priority, lead } from "./project-display.js"

// The revision and all the fields come from the same snapshot the user saw.
function update(ctx, key, value, after) {
  return ctx.save({ ...profileCommand(ctx.board, { [key]: value }), after })
}

export function projectText(ctx, key, heading = "h1") {
  const { projectId, projects, overview } = ctx.board
  const title = key === "name"
  const value = title ? projects.find(p => p.id === projectId).name : overview
  const label = title ? "项目名称" : "项目概述"
  const manage = ctx.can("manage")
  return inlineText(ctx, {
    key, id: "project-" + key, label, value, heading: title ? heading : null,
    className: title ? "project-title grow" : "project-description",
    empty: manage ? "添加项目概述…" : "暂无项目概述",
    placeholder: title ? label : "填写项目目标与范围", maxLength: title ? 100 : 4000,
    saveValue: manage && ((next, after) => update(ctx, key, next, after)),
  })
}

export function projectField(ctx, key, compact = false) {
  const { board: b } = ctx
  const profile = b.profiles[b.projectId]
  const value = profile[key]
  const label = fieldNames[key]
  const date = key.endsWith("Date")
  const content = date ? h("span", "target-date", icon("calendar"),
    h("span", value ? "" : "hint", value || (compact ? label : "未设置")))
    : key === "leadId" ? lead(profile) : key === "status" ? phase(value) : priority(value)
  const line = h("div", "property " + key + "-field", !compact && h("span", "hint", label))
  if (ctx.can("manage")) {
    const trigger = button(content, null, null, "property-trigger", "project-" + key)
    trigger.setAttribute("aria-label", "更改" + label + "，当前" + content.textContent)
    trigger.title = key === "leadId" ? "更改负责人不会更改项目权限" : "更改" + label
    async function set(next) {
      dismiss()
      trigger.focus()
      if (next === value) return
      trigger.disabled = true
      await update(ctx, key, next)
      if (!trigger.isConnected) return
      trigger.disabled = false
      ctx.refresh()
    }
    const menu = fieldMenu(key, profile, b.leadCandidates, set)
    const wrap = popup(trigger, menu, "end")
    wrap.onkeydown = event => { if (event.key === "Escape" && !menu.hidden) event.preventDefault() }
    const toggle = trigger.onclick
    trigger.onclick = () => {
      if (ctx.guardEditor()) return
      toggle()
      if (!menu.hidden) menu.querySelector("[aria-pressed=true]")?.focus()
    }
    line.append(wrap)
  } else line.append(content)
  return line
}
