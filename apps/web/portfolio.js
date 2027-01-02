import { avatar, button, h, icon, tool } from "./ui.js"
import { calendar, choices } from "./project-profile.js"
import { phase, priority, priorities, states } from "./project-display.js"
import { projectForm } from "./onboarding.js"

const fields = { status: "状态", priority: "优先级", leadId: "负责人", targetDate: "目标日期" }
const shortDate = date => date.slice(0, 4) === String(new Date().getFullYear())
  ? Number(date.slice(5, 7)) + "月" + Number(date.slice(8)) + "日" : date.replaceAll("-", ".")

function groups(board, key) {
  if (key === "leadId") {
    const leads = new Map()
    for (const { leadId, leadName } of Object.values(board.profiles)) if (leadId) leads.set(leadId, leadName)
    return [...leads, [null, "未指定"]].map(([id, name]) => ({
      id, name, title: () => [id && avatar({ id, name }), h("span", "truncate", name)],
    }))
  }
  const labels = key === "status" ? states : priorities
  const order = key === "status" ? Object.keys(states) : ["urgent", "high", "medium", "low", "none"]
  return order.map(id =>
    ({ id, name: labels[id], title: () => (key === "status" ? phase : priority)(id) }))
}

// Mount the menu in the top layer so scrolling columns cannot clip it.
function pick(trigger, menu) {
  menu.classList.add("project-pop")
  menu.setAttribute("popover", "auto")
  trigger.after(menu)
  menu.addEventListener("toggle", event => {
    if (event.newState === "closed") {
      trigger.setAttribute("aria-expanded", "false")
      menu.remove()
    }
  })
  trigger.setAttribute("aria-expanded", "true")
  menu.showPopover()
  const rect = trigger.getBoundingClientRect()
  const width = menu.offsetWidth, height = menu.offsetHeight
  const above = rect.bottom + height + 12 > innerHeight && rect.top > innerHeight - rect.bottom
  menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + "px"
  menu.style.top = Math.max(8, Math.min(above ? rect.top - height - 5 : rect.bottom + 5, innerHeight - height - 8)) + "px"
  menu.querySelector('[aria-pressed=true],input')?.focus({ preventScroll: true })
}

function edit(ctx, id, field, value) {
  const profile = ctx.board.profiles[id]
  if (profile[field] !== value)
    return ctx.save({ path: "profile-field", data: { revision: profile.revision, field, value },
      success: "已更新项目" + fields[field] }, id)
}

export function cardField(ctx, id, key, label, child) {
  const profile = ctx.board.profiles[id]
  const title = fields[key] + " · " + label
  const props = { className: "tile-field tile-" + key, title, "aria-label": title }
  if (!ctx.board.projectActions[id].manage) return h("span", props, child)
  const trigger = h("button", { ...props, type: "button", "aria-expanded": "false" }, child)
  trigger.onclick = async () => {
    let candidates
    if (key === "leadId") {
      trigger.disabled = true
      try { candidates = await ctx.projectPeople(id) }
      catch (e) { return ctx.toast(e.message) }
      finally { trigger.disabled = false }
      if (!trigger.isConnected) return
    }
    const commit = value => {
      menu.hidePopover()
      trigger.focus({ preventScroll: true })
      edit(ctx, id, key, value)
    }
    const menu = key === "targetDate" ? calendar(key, profile, fields[key], commit) : choices(key, profile, candidates, commit)
    pick(trigger, menu)
  }
  return trigger
}

function tile(ctx, item, mark, drag) {
  const show = key => ctx.view.value.props.includes(key)
  const { board: b } = ctx
  const { id, name } = item
  const p = b.profiles[id], { total, accepted } = b.stats[id]
  const complete = total && Math.round(100 * accepted / total)
  const priorityMark = priority(p.priority)
  priorityMark.lastChild.remove()
  const owner = p.leadId ? avatar({ id: p.leadId, name: p.leadName }) : icon("person")
  const progress = show("progress") && total > 0 && h("progress", { value: accepted, max: total, className: "tile-progress",
    "aria-label": "工单验收进度", title: "已验收 " + accepted + " / " + total + " · " + complete + "%" })
  const open = button([mark(item), h("strong", "", name)], null, () => ctx.activate(id), "tile-open")
  open.title = name
  const issues = tool("查看项目工单", "right", () => ctx.activate(id, "board"))
  issues.classList.add("tile-issues")
  const tile = h("article", { className: "project-tile", "data-project-card": id, "aria-label": name },
    h("div", "tile-heading", open, issues), progress,
    h("div", "tile-meta",
      show("status") && cardField(ctx, id, "status", states[p.status], phase(p.status)),
      show("priority") && cardField(ctx, id, "priority", priorities[p.priority], priorityMark),
      show("leadId") && cardField(ctx, id, "leadId", p.leadName || "未指定", owner),
      show("total") && total > 0 && h("span", { className: "tile-count", title: "已验收 / 总工单" }, accepted + "/" + total),
      show("targetDate") && cardField(ctx, id, "targetDate", p.targetDate || "设置日期",
        [icon("calendar"), p.targetDate && h("time", { dateTime: p.targetDate }, shortDate(p.targetDate))])))
  if (b.projectActions[id].manage) drag(tile, id)
  return tile
}

export function projectBoard(ctx, items, query, mark) {
  const { board: b } = ctx
  const lanes = query.mode === "swimlane"
  const key = lanes ? "status" : query.group ?? "status"
  const cross = lanes ? query.rows ?? "leadId" : null
  const visible = field => groups(b, field).filter(({ id }) => {
    if (field === "status" && query.hidden.includes(id)) return false
    if (!query.empty) return items.some(item => item[field] === id)
    if (query.tree.op === "or") return true
    return query.tree.nodes.filter(node => node.key === field)
      .every(node => node.not !== node.values.includes(id || "without"))
  })
  const columns = visible(key)
  if (!columns.length) return h("div","empty","显示的列为空。请在显示设置中选择状态列。")
  const container = h("div", { className: "portfolio-lanes lanes" + (lanes ? " portfolio-matrix" : ""),
    "data-group": key, "data-rows": cross })
  let active, target
  function clear() {
    target?.classList.remove("over")
    active?.card.classList.remove("dragging")
    active = target = null
  }
  function drag(card, id) {
    card.draggable = true
    card.ondragstart = event => {
      if (card.querySelector(".project-pop")) return event.preventDefault()
      event.dataTransfer.effectAllowed = "move"
      event.dataTransfer.setData("text/plain", b.projects.find(p => p.id === id).name)
      active = { id, card }
      requestAnimationFrame(() => { if (active?.card === card) card.classList.add("dragging") })
    }
    card.ondragend = clear
  }
  function head(column, count) {
    const create = key !== "leadId" && tool("在「" + column.name + "」新建项目", "plus",
      () => projectForm(ctx, true, { [key]: column.id }))
    return h("div", "portfolio-head", column.title(), h("span", "tile-total", String(count)), create)
  }
  function cells(row, column, rowValue) {
    const here = row.filter(item => b.profiles[item.id][key] === column.id)
    const cell = h("section", { className: "portfolio-column", "data-column": column.id ?? "", "aria-label": column.name },
      !lanes && head(column, here.length), here.map(x => tile(ctx, x, mark, drag)),
      !here.length && !lanes && h("p", "portfolio-empty", "暂无项目"))
    const change = () => {
      if (!active) return
      const p = b.profiles[active.id]
      const field = p[key] !== column.id ? key : null
      if (cross && p[cross] !== rowValue) return field ? null : [cross, rowValue]
      if (field) return [field, column.id]
    }
    cell.ondragover = event => {
      if (!change()) return
      event.preventDefault()
      event.dataTransfer.dropEffect = "move"
      target?.classList.remove("over")
      target = cell
      cell.classList.add("over")
    }
    cell.ondragleave = event => { if (!cell.contains(event.relatedTarget)) cell.classList.remove("over") }
    cell.ondrop = event => {
      const next = change()
      if (!next) return
      event.preventDefault()
      const { id } = active
      clear()
      edit(ctx, id, ...next)
    }
    return cell
  }
  if (!lanes) container.append(...columns.map(c => cells(items, c)))
  else {
    container.style.setProperty("--columns", columns.length)
    container.append(h("div", "portfolio-grid grid-head",
      columns.map(c => head(c, items.filter(x => b.profiles[x.id][key] === c.id).length))))
    const closed = query.closed ??= new Set()
    for (const group of visible(cross)) {
      const row = items.filter(x => b.profiles[x.id][cross] === group.id)
      if (!row.length) continue
      const rowKey = cross + "/" + group.id
      const grid = h("div", "portfolio-grid", columns.map(c => cells(row, c, group.id)))
      const toggle = button([group.title(), h("span", "tile-total", String(row.length))], "chevron", () => {
        if (closed.has(rowKey)) closed.delete(rowKey)
        else closed.add(rowKey)
        display()
      }, "portfolio-toggle")
      function display() {
        grid.hidden = closed.has(rowKey)
        toggle.setAttribute("aria-expanded", String(!grid.hidden))
      }
      display()
      container.append(h("section", "portfolio-swimlane", toggle, grid))
    }
  }
  return container
}
