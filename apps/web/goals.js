import { workspaceTicket } from "./ticket-entry.js"
import { block, button, empty, field, h, icon, submit, tool } from "./ui.js"

export function createGoal({ dialog, filters }) {
  dialog({
    title: "新建目标",
    fields: [field("目标名称", "title", { maxLength: 160, placeholder: "这次希望达成什么结果？" })],
    actions: [submit("创建目标")],
    onSubmit: values => ({ path: "goals", data: { title: values.get("title") }, success: "目标已创建",
      after: item => { filters.goalId = item.id } }),
  })
}

export function goals(ctx) {
  const { board: b, can, filters, navigate } = ctx
  const dispatch = can("dispatch")
  const groups = [...b.goals]
  if (b.tickets.some(t => !t.goalId)) groups.push({ id: null, title: "未归类" })
  return [
    block("项目目标", "进度按已验收的工单数计算。",
      dispatch && button("新建目标", "plus", () => createGoal(ctx), "primary", "new-goal")),
    groups.length ? h("div", "cards", groups.map(goal => {
      const tickets = b.tickets.filter(t => t.goalId === goal.id && t.status !== "duplicate")
      const accepted = tickets.filter(t => t.status === "accepted").length
      const open = () => {
        Object.assign(filters, { goalId: goal.id || "none", status: "", query: "" })
        navigate("board")
      }
      return h("article", "panel goal-card",
        h("div", "row", icon("flag"), h("h3", "grow", goal.title),
          dispatch && tool("添加工单", "plus", () => workspaceTicket(ctx, b.projectId, { goalId:goal.id || "" }))),
        h("progress", { "aria-label": "验收进度", max: Math.max(1, tickets.length), value: accepted }),
        h("div", "row", h("span", "hint grow", accepted + " / " + tickets.length + " 已验收"),
          button("查看工单", "arrow", open, "link")))
    })) : empty("target", "还没有项目目标", "可以先整理目标，也可以直接创建一张未归类工单。"),
  ]
}
