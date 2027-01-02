import { avatar, h, icon } from "./ui.js"
import { unscoped } from "./workspace-context.js"

export function mark(item) {
  const el = avatar(item, "project-mark")
  el.replaceChildren(icon(unscoped(item.id) ? "inbox" : "cube"))
  return el
}

export const states = { planned: "计划中", in_progress: "进行中", paused: "已暂停", completed: "已完成", cancelled: "已取消" }
export const priorities = { none: "未设置", urgent: "紧急", high: "高", medium: "中", low: "低" }
export const phase = key => h("span", "phase " + key, h("i"), states[key])
export const priority = key => h("span", "priority " + key, h("i", "", h("b"), h("b"), h("b")), priorities[key])
export const lead = p => p.leadName ? h("span", "lead", avatar({ id: p.leadId, name: p.leadName }),
  h("span", "truncate", p.leadName)) : h("span", "hint", "未指定")
