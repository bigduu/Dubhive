import { inlineText } from "./inline-text.js"
import { avatar, button, h, icon } from "./ui.js"
import { dismiss, popup } from "./popup.js"

export const states = { planned: "计划中", in_progress: "进行中", paused: "已暂停", completed: "已完成", cancelled: "已取消" }
export const priorities = { none: "未设置", urgent: "紧急", high: "高", medium: "中", low: "低" }
export const phase = key => h("span", "phase " + key, h("i"), states[key])
export const priority = key => h("span", "priority " + key, h("i", "", h("b"), h("b"), h("b")), priorities[key])
export const lead = p => p.leadName ? h("span", "lead", avatar({ id: p.leadId, name: p.leadName }),
  h("span", "truncate", p.leadName)) : h("span", "hint", "未指定")

// The revision and all the fields come from the same snapshot the user saw.
function update(ctx, key, value, after) {
  const { projectId, projects, profiles, overview } = ctx.board
  const { name } = projects.find(p => p.id === projectId)
  const { status, priority, revision, leadId, startDate, targetDate } = profiles[projectId]
  const data = { name, overview, revision, status, priority, leadId, startDate, targetDate, [key]: value }
  return ctx.save({ path: "profile", data, success: "项目已更新", after })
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

export function calendar(key, profile, label, set) {
  const start = key === "startDate"
  const input = h("input", { type: "date", name: key, "aria-label": label, value: profile[key],
    min: (!start && profile.startDate) || "0001-01-01", max: (start && profile.targetDate) || "9999-12-31" })
  const apply = () => { if (input.reportValidity()) set(input.value || null) }
  input.onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); apply() }
  }
  return h("div", "date-picker", input, h("div", "row",
    button("清除", null, () => set(null), "quiet"), button("应用", null, apply, "primary")))
}

export function choices(key, profile, candidates, set) {
  const people = key === "leadId"
  const entries = people ? [[null, "未指定"], ...candidates.map(p => [p.id, p.name])]
    : Object.entries(key === "status" ? states : priorities)
  const menu = h("div", "profile-options", entries.map(([id, name]) => {
    const selected = profile[key] === id
    const item = button([people && id && avatar({ id, name }), h("span", "truncate grow", name),
      selected && icon("check")], null, () => set(id), "profile-option")
    item.setAttribute("aria-pressed", selected)
    return item
  }))
  menu.onkeydown = event => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return
    event.preventDefault()
    const next = event.key === "ArrowDown"
    const target = next ? event.target.nextElementSibling || menu.firstChild : event.target.previousElementSibling || menu.lastChild
    target.focus()
  }
  return menu
}

export function projectField(ctx, key, compact = false) {
  const { board: b } = ctx
  const profile = b.profiles[b.projectId]
  const value = profile[key]
  const label = { status: "状态", priority: "优先级", leadId: "负责人", startDate: "开始日期", targetDate: "目标日期" }[key]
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
    const menu = date ? calendar(key, profile, label, set) : choices(key, profile, b.leadCandidates, set)
    const wrap = popup(trigger, menu, "end")
    wrap.onkeydown = event => { if (event.key === "Escape" && !menu.hidden) event.preventDefault() }
    const toggle = trigger.onclick
    trigger.onclick = () => {
      if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
      toggle()
      if (!menu.hidden) menu.querySelector("[aria-pressed=true]")?.focus()
    }
    line.append(wrap)
  } else line.append(content)
  return line
}
