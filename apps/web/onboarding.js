import { button, h, icon, select, submit, tool } from "./ui.js"

const states = { planned: "计划中", in_progress: "进行中", paused: "已暂停", completed: "已完成", cancelled: "已取消" }
const priorities = { none: "无优先级", urgent: "紧急", high: "高", medium: "中", low: "低" }

export function projectForm(ctx, create = false) {
  const { board: b, dialog } = ctx
  const project = b.projects.find(x => x.id === b.projectId)
  const profile = create ? {} : b.profiles[project.id]
  const start = h("input", { type: "date", name: "startDate", value: profile.startDate })
  const end = h("input", { type: "date", name: "targetDate", value: profile.targetDate })
  start.oninput = () => { end.min = start.value }
  start.oninput()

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
    watch: create ? null : next => [next.profiles[project.id].revision, next.leadCandidates],
    actions: [submit(create ? "创建项目" : "保存更改")],
    onSubmit: values => {
      const data = Object.fromEntries(values)
      data.startDate ||= null
      data.targetDate ||= null
      if (!create) Object.assign(data, { revision: profile.revision, leadId: data.leadId || null })
      return { path: create ? "/projects" : "profile", data, success: create ? "" : "项目已更新" }
    },
  })
}

function projectExamples() {
  const card = (glyph, title, ...items) => h("div", "pi-example",
    h("strong", "", icon(glyph), title), ...items)
  const row = (glyph, label, state) => h("div", "pi-line", icon(glyph), label,
    state && h("small", "", state))
  return [
    ["随时查看项目进度", "查看负责人、目标日期和验收进度。", card("folder", "官网改版",
      h("span", "pi-active", "进行中"),
      h("div", "pi-line", "13 / 21 张工单已验收", h("small", "", "62%")),
      h("progress", { max: 21, value: 13 }),
      h("div", "pi-owner", h("b", "", "M"), "Mia", icon("calendar"), "11 月 20 日"))],
    ["把任务交给 Agent", "为 Bot 指定设备和能力，再选择本轮需要的知识。", card("bot", "发布助手",
      row("device", "工作站", "在线"), row("book", "发布规范", "v2"), row("check", "核对更新说明", "待验收"))],
    ["按目标拆分工单", "在项目下组织目标，逐项跟进工单和交付。", card("folder", "官网改版",
      h("div", "pi-tree", row("target", "发布新版首页"),
        h("div", "pi-tree", row("accept", "更新导航"), row("clock", "检查移动端"))))],
  ]
}

function examples() {
  const pages = projectExamples()
  const preview = h("div", { className: "pi-preview", "aria-live": "polite" })
  const dots = pages.map(() => h("i"))
  let current = 0
  function move(step) {
    current = (current + step + pages.length) % pages.length
    const [title, text, picture] = pages[current]
    const [, , next] = pages[(current + 1) % pages.length]
    preview.replaceChildren(
      h("div", "pi-frame", h("div", "pi-stage", picture), h("div", "pi-caption", h("h3", "", title), h("p", "", text))),
      h("div", { className: "pi-peek", "aria-hidden": true }, h("div", "pi-stage", next.cloneNode(true))))
    dots.forEach((dot, i) => dot.classList.toggle("active", i === current))
  }
  move(0)
  return h("div", "pi-slides", preview,
    h("div", "pi-controls", h("span", "", dots),
      tool("上一个示例", "arrow", () => move(-1)), tool("下一个示例", "arrow", () => move(1))))
}

export function welcome(ctx) {
  const headers = ["名称", "优先级", "状态", "进度", "负责人", "工单数"]
  return h("section", "project-intro",
    h("div", { className: "pi-table", "aria-hidden": true },
      h("div", "", headers.map(name => h("span", "", name))),
      Array.from({ length: 9 }, () => h("div", "", headers.map(() => h("i"))))),
    h("div", "pi-body",
      h("div", "pi-copy", h("span", "", icon("folder"), "项目"),
        h("h1", "", "从一个项目开始协作"),
        h("p", "", "把目标拆成工单，交给团队和 Bot 执行。在项目里跟进进度，逐项验收交付。"),
        button("新建项目", "plus", () => projectForm(ctx, true), "primary", "first-project")),
      examples()))
}
