import { avatar, button, h, icon, select, submit } from "./ui.js"
import { bindDateRange, calendar } from "./form-kit.js"
import { states, priorities } from "./project-display.js"
import { profileCommand } from "./project-model.js"

export const fieldNames = { status:"状态", priority:"优先级", leadId:"负责人", startDate:"开始日期", targetDate:"目标日期" }

export function projectForm(ctx, create = false, initial = {}) {
  const { board: b, dialog } = ctx
  if (b.user.guest || !create && (!b.projectId || !ctx.can("manage"))) return
  const project = !create && b.projects.find(x => x.id === b.projectId)
  const profile = create ? initial : b.profiles[b.projectId]
  const start = h("input", { type: "date", name: "startDate", value: profile.startDate })
  const end = h("input", { type: "date", name: "targetDate", value: profile.targetDate })
  bindDateRange(start, end)

  const lead = select("负责人", "leadId", create ? [[b.user.id, b.user.name]]
    : [["", "暂不指定"], ...b.leadCandidates.map(x => [x.id, x.name])], profile.leadId, false)
  lead.lastChild.disabled = create
  dialog({
    title: create ? "新建项目" : "编辑项目", className: "project-editor",
    fields: [
      h("label", "pe-title", h("span", "", icon("folder")),
        h("input", { name: "name", required: true, maxLength: 100, "aria-label": "项目名称",
          placeholder: "项目标题", value: create ? "" : project.name })),
      h("textarea", { name: "overview", rows: 3, maxLength: 4000, "aria-label": "项目概述",
        placeholder: "填写项目目标或初始背景（选填）", value: create ? "" : b.overview }),
      h("div", "pe-people", lead,
        select("状态", "status", Object.entries(states), profile.status),
        select("优先级", "priority", Object.entries(priorities), profile.priority)),
      h("div", "pe-dates", h("label", "field", "开始日期", start), h("label", "field", "目标日期", end)),
      h("div", "pe-access", icon("lock"), create ? "仅你可见，创建后可邀请成员或团队。" : "变更负责人不会更改项目权限。"),
    ],
    watch: create ? null : next => [next.profiles[project.id]?.revision, next.leadCandidates],
    actions: [submit(create ? "创建项目" : "保存更改")],
    onSubmit: values => profileCommand(create ? null : b, Object.fromEntries(values)),
  })
}

export function fieldMenu(key, profile, candidates, set) {
  if (key.endsWith("Date")) {
    const range = key === "startDate" ? { max:profile.targetDate } : { min:profile.startDate }
    return calendar(key, fieldNames[key], { value:profile[key], ...range }, set)
  }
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
