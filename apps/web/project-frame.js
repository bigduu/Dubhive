import { button, h, icon, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"
import { properties, chatPanel } from "./project-detail.js"
import { projectLinks, canOpen } from "./pages.js"
import { navigation } from "./shell.js"
import { agents } from "./live.js"
import { editColumns, workflow } from "./columns.js"
import { workflowLibrary } from "./workflows.js"
import { ticketModes, shape } from "./view-model.js"

function projectTabs(manage, ctx) {
  const { tab, navigate } = ctx
  const tabsBar = h("nav", { id: "tabs", "aria-label": "项目导航" })
  const secondary = h("div", "view-choices")
  for (const [key, {label,glyph,pinned}] of projectLinks) {
    if (!canOpen(key, ctx.board)) continue
    const pin = ctx.board.user.guest || pinned || tab === key
    const text = key === "board" ? "工单" + ticketModes[ctx.view?.value.mode ?? "board"] : label
    const el = navigation(text, pin ? null : glyph, () => navigate(key), tab === key)
    el.dataset.tab = key
    if (key === "board" && tab === "board") {
      el.append(icon("chevron"))
      const modes = h("div", "view-choices")
      for (const [value, title] of Object.entries(ticketModes)) {
        const action = navigation("工单"+title, shape(value), () => ctx.view.layout(value), ctx.view.value.mode === value)
        action.value = value
        modes.append(action)
      }
      if (!ctx.board.user.guest) modes.append(toolLink("工作流库", "workflow", () => workflowLibrary(ctx), "board-workflows"))
      if (!ctx.board.user.guest) modes.append(toolLink("自动化", "clock", () => navigate("automations"), "board-automations"))
      if (manage) modes.append(toolLink("自定义列", "display", () => editColumns(ctx), "board-settings"))
      tabsBar.append(popup(el, modes))
    } else (pin ? tabsBar : secondary).append(el)
  }
  if (ctx.board.user.guest) return [tabsBar]
  if (ctx.can("dispatch")) secondary.prepend(toolLink("项目待分配", "triage", () => {
    ctx.filters.triageScope = { project:ctx.board.projectId }
    navigate("triage")
  }, "project-triage"))
  secondary.prepend(toolLink("工作流", "workflow", () => workflow(ctx), "project-workflow"))
  if (manage) secondary.append(toolLink("新建智能体", "bot", () => ctx.newAgent(), "quick-agent"))
  return [tabsBar, popup(tool("更多项目操作", "more", null, "project-more"), secondary, "project-menu")]
}

function toolLink(text, glyph, fn, id) {
  return button(text, glyph, () => { dismiss(); fn() }, "nav-link", id)
}

export function projectAside(ctx) {
  const { tab, navigate, filters, redraw, guardEditor } = ctx
  if (ctx.tab === "chat") return chatPanel(ctx)
  const pane = properties(ctx)
  if (tab !== "overview") {
    pane.classList.add("sheet")
    pane.prepend(h("header", "side-head", icon("doc"), h("strong", "grow", "概览"),
      button("活动", "pulse", () => navigate("activity"), "quiet"),
      tool("关闭概览", "cross", () => { if (!guardEditor()) { filters.showPanel = false; redraw() } })))
  }
  return pane
}

export function projectHeader(ctx, topbar, title, panel, small) {
  const { tab, activate, navigate, newTicket } = ctx
  const manage = ctx.can("manage")
  const switcher = button(h("strong", "truncate", title), "folder", null, "header-title")
  switcher.title = title + " · 切换项目"
  ctx.boardControls = h("div", "board-tools")
  const activity = agents(ctx)
  topbar.append(popup(switcher, h("div", "view-choices", button("全部项目", "portfolio", () => navigate("projects"), "result"),
    ctx.board.projects.map(p => button(h("span", "truncate", p.name), "folder", () => activate(p.id), "result")))),
    ...projectTabs(manage, ctx), ctx.boardControls, h("span", "grow"))
  if (!manage) topbar.append(h("span", "role", [ctx.can("dispatch") && "可派工", ctx.can("review") && "可验收"].filter(Boolean).join(" · ") || "只读"))
  if (activity) topbar.append(activity)
  if (tab !== "overview") {
    panel.classList.add("side-button")
    panel.append(h("span", "", tab === "chat" && !small ? "工单与概览" : "概览"))
  }
  topbar.append(panel)
  if (ctx.can("dispatch")) topbar.append(tool("新建工单", "new", newTicket, "new-ticket"))
}
