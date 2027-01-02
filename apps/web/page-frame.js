import { button, h, hint, icon, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"
import { properties } from "./project-detail.js"
import { projectAside, projectHeader } from "./project-frame.js"
import { pages, workspaceTabs, canOpen } from "./pages.js"
import { screens } from "./screens.js"
import { navigation, renderShell, findWork } from "./shell.js"
import { ticketHeader, ticketProperties } from "./ticket-frame.js"
import { code } from "./ticket-code.js"
import { viewState } from "./saved-views.js"

const $ = selector => document.querySelector(selector)

function workspaceHeader(ctx, topbar, title, guestHome) {
  const { board, tab, filters, navigate, newTicket } = ctx
  if (pages[tab].section === "preferences") {
    topbar.append(h("span","hint","个人设置"),icon("right"),h("strong","",title))
  } else if (guestHome) {
    topbar.append(h("strong","","已授权项目"),h("span","grow"),h("span","role","只读"))
  } else {
    const titleButton = button([h("strong", "truncate", title), icon("chevron")], pages[tab].glyph, null, "header-title")
    const choices = workspaceTabs.filter(([key]) => canOpen(key,board))
      .map(([key, {label,glyph}]) => navigation(label, glyph, () => {
        if (key === "triage") filters.triageScope = {}
        navigate(key)
      }, key === tab))
    topbar.append(popup(titleButton, h("div", "view-choices", choices)))
    if (!ctx.view && !pages[tab].ownToolbar) {
      topbar.append(tool("搜索工作空间", "search", () => findWork(ctx)), h("span", "grow"))
      if (tab !== "teams") topbar.append(tool("新建工单", "plus", newTicket))
    }
  }
}

function panelToggle(ctx, ticket, key, shown, small) {
  const { tab, filters, dialog, guardEditor, redraw } = ctx
  const panel = tool(ticket ? "工单属性" : tab === "chat" && !small ? "项目工单与概览" : "项目属性与资源", ticket || tab === "overview" ? "panel" : "doc", () => {
    if (guardEditor()) return
    if (small) {
      const show = next => dialog({
        title: ticket ? "工单属性" : "项目概览",
        drawer: true, className: "mobile-side",
        fields: [ticket ? ticketProperties(next, next.board.tickets.find(t => t.id === ticket.id)) : properties(next)],
        watch: b => [b.profiles, b.stats, b.devices, b.bots, b.knowledge, b.grants, b.boardColumns, ticket && b.tickets], live: show })
      show(ctx)
    } else {
      filters[key] = !shown
      redraw()
    }
  }, "properties-toggle")
  panel.setAttribute("aria-expanded", String(shown))
  return panel
}

export function renderPage(ctx, { project, ticket, shell, page, small, compact }) {
  const { board, tab, filters, activate, toggleMenu } = ctx
  const { projects } = board
  const guestHome = board.user.guest && tab === "projects"
  const title = project?.name ?? (ticket ? "无项目" : pages[tab].unscopedLabel ?? pages[tab === "created" ? "mine" : tab].label)
  document.title = (ticket ? code(ticket) + " · " + ticket.title : title) + " · Dubhive"
  const focus = document.activeElement
  const lastSearch = $("main input[type=search]")
  const scroll = page.querySelector(".lanes")?.scrollLeft
  const topbar = $("#topbar")
  const panelKey = ticket ? "showTicketPanel" : tab === "chat" ? "showChatPanel" : "showPanel"
  const showPanel = !!(project || ticket) && !small && (filters[panelKey] ?? (tab === "overview" || tab === "chat" || !!ticket))
  if (!guestHome && pages[tab].collection) viewState(ctx)
  dismiss()
  shell.classList.toggle("personal-chat",tab==="personal")
  renderShell(ctx, project)
  const toggle = tool("切换导航", "panel", toggleMenu, "hamburger")
  toggle.setAttribute("aria-expanded", String(!$("#rail").inert))
  toggle.setAttribute("aria-controls", "rail")
  topbar.replaceChildren(toggle)
  if (project || ticket) {
    const panel = panelToggle(ctx, ticket, panelKey, showPanel, small)
    if (ticket) topbar.replaceChildren(...ticketHeader(ctx, ticket, toggle, panel).filter(Boolean))
    else projectHeader(ctx, topbar, title, panel, small)
  } else workspaceHeader(ctx, topbar, title, guestHome)

  const rendered = guestHome ? [h("div","overview",projects.length ? projects.map(p =>
    button(h("span","truncate",p.name),"folder",()=>activate(p.id),"resource")) :
    [h("h3","","暂无可查看的项目"),hint("请联系项目管理员授权。")])]
    : screens[pages[tab].screen ?? tab](ctx,topbar,{ticket,triageProject:ctx.triageProject,rail:$("#rail")})
  const content = Array.isArray(rendered) ? rendered : [rendered]
  page.dataset.view = tab
  if (page.firstChild !== content[0] || content.length !== 1) page.replaceChildren(...content)
  $("main > .properties")?.remove()
  if (showPanel) $("main").append(ticket ? ticketProperties(ctx, ticket) : projectAside(ctx))
  restorePosition({ page, scroll, tab, view:ctx.view, focus, lastSearch, compact })
}

function restorePosition({ page, scroll, tab, view, focus, lastSearch, compact }) {
  const lanes = page.querySelector(".lanes")
  if (lanes && scroll != null) lanes.scrollLeft = scroll
  else if (lanes && view && tab !== "projects") {
    // Keep a board whose active columns are off screen from looking empty.
    // Only position on entry. Live refreshes preserve intentional scrolling.
    const first = lanes.querySelector("[data-ticket]")?.closest(".lane")
    if (first) {
      const box = first.getBoundingClientRect()
      const track = lanes.getBoundingClientRect()
      if (box.right > track.right) lanes.scrollLeft = box.left - track.left
    }
  }
  const search = $("main input[type=search]")
  if (search && lastSearch?.name === search.name) {
    if (tab === "knowledge") {
      search.value = lastSearch.value
      search.oninput()
    }
    if (focus === lastSearch) {
      if (search.closest(".pop-body")?.hidden) search.closest(".popup").firstChild.click()
      search.focus({ preventScroll: true })
      search.setSelectionRange(lastSearch.selectionStart, lastSearch.selectionEnd)
    }
  }
  const selected = $("#tabs [aria-current]")
  if (selected && compact) selected.scrollIntoView({ inline: "nearest", block: "nearest" })
}
