import { code } from "./ticket-code.js"
import { button, empty, h, icon, stamp } from "./ui.js"
import { ticketDestinations } from "./workspace-context.js"
import { welcome } from "./onboarding.js"
import { mark } from "./project-display.js"
import { collectionPage } from "./view-toolbar.js"
import { tableView } from "./view-table.js"
import { timeline } from "./timeline.js"
import { projectBoard } from "./portfolio.js"

export function directory(ctx,topbar) {
  const { view,board:b,activate } = ctx
  const v = view.value
  return collectionPage(ctx,topbar,(items,clear,change)=>{
    if (!b.projects.length) return welcome(ctx)
    if (!items.length) return empty("search","没有匹配的项目",null,
      clear && button(view.saved ? "恢复视图筛选" : "清除筛选","refresh",clear))
    if (v.mode==="timeline") return timeline(items,b.profiles,activate,mark)
    if (v.mode==="board" || v.mode==="swimlane") {
      return projectBoard(ctx,items,{ ...v,group:v.boardGroup,closed:view.collapsed },mark)
    }
    return tableView(ctx,items,change,mark)
  })
}

export function inbox({ board: b, openReview }) {
  const projects = new Map(ticketDestinations(b).map(x => [x.id, x]))
  return b.reviews.length ? [h("div", "review-list", b.reviews.map(row => {
    const p = projects.get(row.projectId)
    return h("button", { className: "inbox-row", type: "button", onclick: event => openReview(row, event) },
      h("span", "project-name", mark(p), h("span", "truncate", p.name)),
      h("code", "", code(row)), h("strong", "grow", row.title),
      h("span", "badge", row.pendingReview ? "待审查" : "待验收"),
      h("span", "attachment", icon(row.kind === "human" ? "person" : "bot"), row.botName + " · 第 " + row.generation + " 轮"),
      h("time", "hint", stamp(row.completedAt)), icon("right"))
  }))] : [empty("inbox", "没有待验收的交付", "你有权验收的交付会在这里显示。")]
}
