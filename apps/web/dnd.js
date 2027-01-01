import { ticketCode } from "./ticket-code.js"
import { stageDestination } from "./stage-move.js"
import { requiresRework } from "./runs.js"
import { h, select, submit } from "./ui.js"
import { confirmHandoff } from "./column-handoff.js"

// Cross-column drops select a command. Only the existing ticket forms may
// submit commands that change a ticket's execution or review state.
const transitions = {
  backlog: { queued: "dispatch", running: "dispatch" },
  queued: { backlog: "cancel" },
  review: { accepted: "accept", backlog: "rework" },
}
const actions = {
  dispatch: ["dispatch", "设置派工"], cancel: ["dispatch", "确认取消派工"],
  accept: ["review", "确认验收"], rework: ["review", "填写返工意见"],
}

let drag, saving = false
export const isDragging = () => !!drag
export const cancelDrag = () => drag?.cancel()

function destination(ctx, source, target) {
  if (source.stage === "workflow") return stageDestination(ctx,source,target)
  const same = source.id === target.id
  if (same && ctx.view?.value.sort !== "manual") return { error: "请切换到手动顺序再调整列内位置。" }
  if (same || (source.stage === "backlog" && target.stage === "backlog")) {
    if (!ctx.can("dispatch")) return { error: "需要派工权限才能调整顺序。" }
    if (!ctx.board.ticketOrder?.[target.id]) return { error: "尚未取得列顺序，请刷新后重试。" }
    return { sort: true, label: target.name }
  }
  const action = transitions[source.stage]?.[target.stage]
  if (!action) {
    if (source.stage === "running") return { error: "请等待执行端回传结果，不能手动切换执行状态。" }
    if (source.stage === "accepted") return { error: "工单已验收，不能再改为其他状态。" }
    if (source.stage === "queued") return { error: "设备接单后会自动开始执行。可拖回待办以取消派工。" }
    if (source.stage === "review") return { error: "请验收交付或退回返工。" }
    return { error: "请先派工，收到交付后才能验收。" }
  }
  if (action === "rework" && source.cards[source.index].handlerId &&
      source.cards[source.index].handlerId !== ctx.board.user.id && !ctx.can("manage"))
    return { error: "请由指定处理人或项目管理员退回待办。" }
  if (action === "accept") {
    const id = source.cards[source.index].assignmentId
    const squad = ctx.board.assignments.find(a => a.id === id)?.autonomy
    if (squad && squad.phase!=="review") return { error: "小队尚未交付汇总结果，请打开工单核对。" }
    if (ctx.board.assignments.find(a => a.id === id)?.pendingReview) return { error: "请先打开工单完成审查，再交接下一步。" }
    if (ctx.board.ciBlocked?.[source.cards[source.index].id]) return { error: "CI 通过后才能验收。请打开工单查看运行记录。" }
    if (requiresRework(ctx.board.assignments.find(a => a.id === id))) return { error: "Git 工作流尚未通过，请退回返工。" }
  }
  const [permission, prompt] = actions[action]
  if (!ctx.can(permission)) return { error: permission === "review" ? "需要验收权限。" : "需要派工权限。" }
  return { action, prompt, label: target.name, columnId: target.stage === "backlog" ? target.id : undefined }
}

// Anchors are real ticket IDs, not offsets into a possibly filtered lane.
function position(source, target, index) {
  const same = source.id === target.id
  if (same && index === source.index) return null
  const before = same ? index < source.index : index < target.cards.length
  const anchor = target.cards[index] ?? target.cards.at(-1)
  return { columnId: target.id, anchorId: anchor?.id ?? null, side: before ? "before" : "after" }
}

async function apply(ctx, source, move, confirm) {
  if (saving || !move) return
  if (move.error) return ctx.toast(move.error)
  if (move.confirm) return move.confirm()
  if (move.action) return confirm(move)
  if (source.stage === "workflow") {
    source = { ...source, id:source.id.slice(7) }
    move = { ...move, columnId:move.columnId.slice(7) }
  }
  const item = source.cards[source.index]
  const path = "tickets/" + encodeURIComponent(item.id) + "/order"
  const data = {
    ...move, operationId: crypto.randomUUID(), version: item.version,
    revision: ctx.board.ticketOrder[move.columnId].revision, sourceRevision: ctx.board.ticketOrder[source.id].revision,
  }
  const target = ctx.board.boardColumns.find(c => c.id === move.columnId)
  if (source.id !== move.columnId && target?.handoff) return confirmHandoff(ctx, target, item, path, data)
  saving = true
  try {
    await ctx.reorder(path, data)
    ctx.toast(source.id === move.columnId ? "已调整列内顺序" : "工单已移动")
  } catch (error) {
    ctx.toast(error.status ? error.message : "未收到排序回执，请核对最新顺序。")
  } finally {
    saving = false
  }
}

// Detail edits append to the planning lane. Keep revision checks and any
// handoff confirmation identical to a board drop, even with a filtered list.
export function moveToPlanningLane(ctx, ticket, columnId) {
  const source = { id:ticket.columnId, stage:"backlog", cards:[ticket], index:0 }
  return apply(ctx, source, { columnId, anchorId:null, side:"after" })
}

function choose(ctx, source, columns, confirm) {
  if (saving) return
  const choices = []
  for (const target of columns) {
    if (source.id === target.id) continue
    const move = destination(ctx, source, target)
    if (move.error) continue
    if (move.sort) choices.push(["移至「" + target.name + "」末尾", position(source, target, target.cards.length)])
    else choices.push([move.prompt + " · " + target.name + "…", move])
  }
  if (destination(ctx, source, source).sort) {
    source.cards.forEach((ticket, index) => {
      if (index === source.index) return
      const side = index < source.index ? "之前" : "之后"
      const label = "第 " + (index + 1) + " 位 · " + ticketCode(ticket.number) + " " + side
      choices.push([label, position(source, source, index)])
    })
  }
  const options = [["", "选择操作或位置"], ...choices.map(([label], i) => [String(i), label])]
  ctx.dialog({
    title: source.cards[source.index].title, eyebrow: "移动工单",
    fields: [select("移动到", "destination", options, "")],
    actions: [submit("继续")],
    watch: next => [next.ticketOrder, next.boardColumns],
    onSubmit: values => {
      const selected = choices[values.get("destination")]
      if (!selected) return
      ctx.closeModal()
      apply(ctx, source, selected[1], confirm)
    },
  })
}

// Ignore the dragged card when finding a slot. Dropping in the middle of
// another card moves exactly to its position, in either direction.
function slot(cards, origin, y) {
  let low = 0, high = cards.length
  while (low < high) {
    const mid = (low + high) >> 1
    const box = cards[mid].firstElementChild.getBoundingClientRect()
    const middle = box.top + box.height / 2
    if (y > middle + (mid < origin ? 1 : -1)) low = mid + 1
    else high = mid
  }
  return low
}

function scrollAtEdge(value, start, end) {
  if (value < start || value > end) return 0
  const edge = Math.min(48, (end - start) / 4)
  if (value < start + edge) return -Math.ceil((start + edge - value) / 3)
  if (value > end - edge) return Math.ceil((value + edge - end) / 3)
  return 0
}

function track(event, ctx, columns, column, wrap, card, confirm) {
  if (saving || drag || !event.isPrimary || event.button !== 0) return
  const handle = event.target.closest("button")
  if (!handle || handle.classList.contains("issue-peek") || (event.pointerType === "touch" && handle === card)) return
  const source = wrap.closest("[data-lane]")
  const board = source.closest(".lanes")
  const page = board.closest("#page")
  const vertical = column.changeRow ? board : page
  const others = [...source.querySelectorAll(".ticket-wrap")].filter(el => el !== wrap)
  const { pointerId, clientX: startX, clientY: startY } = event
  const bounds = card.getBoundingClientRect()
  const controller = new AbortController()
  const listen = (node, type, fn) => node.addEventListener(type, fn, { capture: true, signal: controller.signal })
  let x = startX, y = startY, ghost, tip, frame, target, marker, drop

  function lift() {
    const copy = card.cloneNode(true)
    copy.removeAttribute("data-ticket")
    ghost = h("div", { className: "ticket-ghost", "aria-hidden": true, inert: true }, copy)
    ghost.style.width = bounds.width + "px"
    tip = h("div", { className: "dnd-feedback", role: "status", hidden: true })
    document.body.append(ghost, tip)
    document.body.classList.add("moving-ticket")
    wrap.classList.add("is-moving")
    handle.setPointerCapture(pointerId)
    // A click can follow pointerup even after Escape cancelled the drag.
    const suppress = click => {
      if (click.detail) click.stopImmediatePropagation()
    }
    window.addEventListener("click", suppress, { capture: true, once: true })
    window.addEventListener("pointerdown", () => window.removeEventListener("click", suppress, true),
      { capture: true, once: true })
  }

  function clearTarget() {
    target?.classList.remove("drop-target", "drop-invalid")
    marker?.classList.remove("drop-before", "drop-after")
    marker = target = drop = null
    if (tip) tip.hidden = true
  }

  function paint() {
    clearTarget()
    ghost.style.transform = "translate3d(" + (bounds.left + x - startX) + "px," + (bounds.top + y - startY) + "px,0) rotate(1deg)"
    target = document.elementFromPoint(x, y)?.closest("[data-lane]")
    if (!target || !board.contains(target)) return
    if (column.changeRow && !target.dataset.row) return
    const to = columns.find(c => c.id === target.dataset.lane)
    if (!to) return
    let allowed
    if (column.changeRow && target.dataset.row !== source.dataset.row) {
      allowed = column.id === to.id ? column.changeRow(column.cards[column.index], target.dataset.row)
        : { error: "请先在同一列调整分组，再切换工单状态。" }
    } else allowed = destination(ctx, column, to)
    if (allowed.sort) {
      const cards = target === source ? others : [...target.querySelectorAll(".ticket-wrap")]
      const index = slot(cards, target === source ? column.index : -1, y)
      drop = position(column, to, index)
      if (!drop) return
      marker = cards[index] ?? cards.at(-1)
      marker?.classList.add(cards[index] ? "drop-before" : "drop-after")
      if (target === source) return
    } else {
      drop = allowed
    }
    target.classList.add(drop.error ? "drop-invalid" : "drop-target")
    const rect = target.getBoundingClientRect()
    const area = page.getBoundingClientRect()
    tip.textContent = drop.error ?? (allowed.sort ? (to.handoff ? "确认交接 · " : "移至") + "「" + to.name + "」" : "松开后" + drop.prompt)
    tip.hidden = false
    const half = tip.offsetWidth / 2 + 8
    tip.style.left = Math.max(half, Math.min(innerWidth - half, rect.left + rect.width / 2)) + "px"
    const middle = (Math.max(rect.top + 42, area.top) + Math.min(rect.bottom, area.bottom)) / 2
    const top = bounds.top + y - startY
    const bottom = top + bounds.height
    const space = tip.offsetHeight / 2 + 12
    tip.style.top = (middle < top - space || middle > bottom + space ? middle
      : bottom + 2 * space <= area.bottom ? bottom + space : top - space) + "px"
  }

  function scroll() {
    if (!wrap.isConnected) return cancelDrag()
    const rect = board.getBoundingClientRect()
    const area = page.getBoundingClientRect()
    const left = board.scrollLeft, top = vertical.scrollTop
    if (y >= area.top && y <= area.bottom) board.scrollLeft += scrollAtEdge(x, rect.left, rect.right)
    if (x >= rect.left && x <= rect.right) vertical.scrollTop += scrollAtEdge(y, area.top, area.bottom)
    if (left !== board.scrollLeft || top !== vertical.scrollTop) paint()
    frame = requestAnimationFrame(scroll)
  }

  function move(e) {
    if (e.pointerId !== pointerId) return
    x = e.clientX
    y = e.clientY
    if (!ghost) {
      if (Math.hypot(x - startX, y - startY) < 5) return
      lift()
      frame = requestAnimationFrame(scroll)
    }
    paint()
  }

  function cancel() {
    controller.abort()
    drag = null
    cancelAnimationFrame(frame)
    clearTarget()
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
    wrap.classList.remove("is-moving")
    document.body.classList.remove("moving-ticket")
    ghost?.remove()
    tip?.remove()
  }

  drag = { cancel }
  listen(window, "pointermove", move)
  listen(window, "pointerup", e => {
    if (e.pointerId !== pointerId) return
    if (ghost) move(e)
    const choice = drop
    cancel()
    if (!choice || !wrap.isConnected) return
    apply(ctx, column, choice, confirm)
  })
  listen(window, "pointercancel", cancel)
  listen(handle, "lostpointercapture", cancel)
  listen(window, "blur", e => { if (e.target === window) cancel() })
  listen(window, "resize", cancel)
  listen(document, "visibilitychange", cancel)
  listen(window, "keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
  })
}

export function movable(ctx, card, columns, lane, index, confirm) {
  if (!ctx.can("dispatch") && !(["review","workflow"].includes(lane.stage) && ctx.can("review"))) return card
  const column = { ...lane, index }
  const available = (column.cards.length > 1 && destination(ctx, column, column).sort) ||
    columns.some(target => target.id !== column.id && !destination(ctx, column, target).error)
  const name = "移动 " + ticketCode(column.cards[index].number)
  const grip = available && h("button", { type: "button", className: "ticket-grip", "aria-label": name,
    "aria-haspopup": "dialog", title: name + " · 拖动或点按选择位置", onclick: () => choose(ctx, column, columns, confirm) })
  const wrap = h("div", "ticket-wrap", card, grip)
  wrap.onpointerdown = e => track(e, ctx, columns, column, wrap, card, confirm)
  return wrap
}
