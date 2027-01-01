import { button, h, hint, icon, submit, tool } from "./ui.js"
import { planSummary } from "./runs.js"
import { dismiss } from "./popup.js"
import { handoffChoices, handoffSelect, selection } from "./column-handoff.js"

const rules = {
  planning: ["Backlog", "收集待评估的需求，确定优先级后再安排执行。"],
  backlog: ["手动整理", "在工单内派工，或拖到执行列选择智能体。"],
  queued: ["派工人", "确认派工或预约后，等待执行设备接单。开始前可取消。"],
  running: ["智能体", "设备接单后自动进入。查看实时输出，等待交付。"],
  review: ["验收人", "收到交付后，可验收通过或填写意见退回返工。"],
  blocked: ["手动整理", "暂存未派工或已退回的工单。执行中的工单不能移入。"],
  accepted: ["结束", "验收通过后归入此列，保留交付内容和验收记录。"],
}

export function workflow(ctx, ticketId) {
  dismiss()
  const { board: b } = ctx
  if (b.projectId == null) {
    ctx.dialog({
      drawer:true, title:"工作流", eyebrow:"工作空间", className:"workflow-dialog",
      fields:[planSummary(ctx,ticketId),hint("无项目工单使用工作空间的智能体和工作流。最终交付仍需人工验收。")],
      watch:next=>[next.workflowSettings,next.workflows,next.bots,ticketId && next.tickets],
      live:next=>workflow(next,ticketId),
    })
    return
  }
  const project = b.projects.find(p => p.id === b.projectId)
  const current = board => ticketId && board.boardColumns.find(c => board.ticketOrder[c.id].ids.includes(ticketId))?.id
  const selected = current(b)
  const choices = handoffChoices(b)
  const steps = b.boardColumns.map(c => {
    const [who, action] = rules[c.id] ?? (c.handoff ?
      ["进入时交给", selection(choices,c.handoff)?.label ?? "当前无可用交接对象"] :
      ["手动整理", "自定义列，移入时不派工。"])
    return h("li", { className: "workflow-step", "data-step": c.id, "aria-current": c.id === selected ? "step" : null },
      h("i", "point " + c.stage),
      h("div", "grow", h("div", "row", h("strong", "grow", c.name),
        c.id === selected && h("small", "current-label", "当前"), c.hidden && h("small", "", "已隐藏"), h("span", "hint", who)), hint(action)))
  })
  ctx.dialog({
    drawer: true, title: "工作流", eyebrow: project.name, className: "workflow-dialog",
    fields: [planSummary(ctx, ticketId), h("div", "row", h("span", "grow", "看板列与交接"),
      ctx.can("manage") && button("自定义列", "display", () => editColumns(ctx), "quiet", "workflow-settings")),
      h("ol", "workflow-steps", steps), hint("仅用于本项目。调整看板列的顺序不会改变派工和验收规则。")],
    watch: next => [next.columnRevision, current(next), next.workflowSettings, next.workflows, ticketId && next.tickets], live: next => workflow(next, ticketId),
  })
}

export function editColumns(ctx, focusId) {
  const { board: b, dialog } = ctx
  if (!ctx.can("manage") || b.projectId == null) return
  dismiss()
  const columns = structuredClone(b.boardColumns)
  const choices = handoffChoices(b)
  const rows = h("div", "column-editor")
  const notice = h("p", { className: "hint", role: "status" })
  const add = button("添加自定义列", "plus", () => {
    const column = { id: "custom-" + crypto.randomUUID(), stage: "backlog", hidden: false, name: "" }
    columns.splice(columns.findIndex(c => c.id === "queued"), 0, column)
    render(column.id)
  }, "quiet", "add-column")

  function preview() {
    const kept = new Set(columns.map(c => c.id))
    const moved = b.tickets.filter(t => t.status === "backlog" && t.columnId && !kept.has(t.columnId)).length
    const manual = columns.filter(c => c.stage === "backlog" && !c.hidden)
    const target = manual.find(c => c.id === "backlog") ?? manual[0] ?? columns.find(c => c.id === "backlog")
    notice.textContent = moved ? "保存后，删除列中的 " + moved + " 张工单将移到「" +
      target.name + "」" + (target.hidden ? "（已隐藏，可在列表中查看）" : "") + "。" : "隐藏列只影响看板。列表仍会显示全部工单。"
  }

  function render(focus) {
    rows.replaceChildren()
    for (const [index, column] of columns.entries()) {
      const move = by => {
        columns.splice(index, 1)
        columns.splice(index + by, 0, column)
        render(column.id)
      }
      const prev = tool("左移", "right", () => move(-1))
      prev.classList.add("move-left")
      prev.disabled = index === 0
      const next = tool("右移", "right", () => move(1))
      next.disabled = index + 1 === columns.length
      const visible = h("input", { type: "checkbox", checked: !column.hidden, "aria-label": "显示该列",
        onchange: e => {
          column.hidden = !e.target.checked
          preview()
        } })
      const input = h("input", { name: "columnName", value: column.name, placeholder: "列名", required: true,
        maxLength: 24, "aria-label": "列名", oninput: e => {
          column.name = e.target.value
          preview()
        } })
      input.readOnly = !!column.shared
      const remove = tool("删除列", "cross", () => {
        columns.splice(index, 1)
        render()
      })
      const kind = column.id === "planning" ? "Backlog" : column.stage === "backlog" ? "手动" :
        ({ queued: "派工", running: "执行", review: "验收", accepted: "完成" })[column.stage]
      rows.append(h("div", { className: "column-line", "data-column": column.id }, visible, input,
        column.builtin ? h("small", "", kind) : handoffSelect(choices,column),
        prev, next, column.builtin || column.shared ? h("span", "fixed-column", icon("lock")) : remove))
    }
    preview()
    add.disabled = columns.length >= 24
    if (focus) rows.querySelector('[data-column="' + focus + '"] input[name]')?.select()
  }
  render()
  dialog({
    title: "看板列设置", eyebrow: "项目工作流", className: "column-dialog",
    fields: [hint("勾选显示列。自定义列可设置进入时交给谁。移入时确认交接，新建时预选该对象。"), rows, add, notice],
    actions: [submit("保存设置")], watch: next => next.columnRevision,
    init: () => queueMicrotask(() => {
      if (focusId) rows.querySelector('[data-column="' + focusId + '"] input[name]')?.select()
    }),
    onSubmit: () => ({
      path: "columns", data: { revision: b.columnRevision, columns, operationId: crypto.randomUUID() },
      success: "看板列已更新", after: () => { ctx.filters.status = "" },
    }),
  })
}

export function laneControls(ctx, container) {
  const choices = handoffChoices(ctx.board)
  for (const lane of container.querySelectorAll(".lane[data-lane]")) {
    const column = ctx.board.boardColumns.find(c => c.id === lane.dataset.lane)
    if (!column) continue
    const header = lane.querySelector(".lane-head")
    if (column.handoff && ctx.can("dispatch")) {
      const label = selection(choices,column.handoff)?.label ?? "请重新配置"
      const chip = button([icon("right"),h("span","truncate",label)],null,() =>
        ctx.can("manage") ? editColumns(ctx,column.id) : workflow(ctx),"column-handoff")
      chip.title = "进入时交给 " + label
      header.after(chip)
    }
    if (!ctx.can("manage")) continue
    if (column.id === "planning") header.title = "Backlog · 待规划"
    const settings = tool("编辑「" + column.name + "」列", "more", () => editColumns(ctx, column.id))
    settings.classList.add("column-options")
    header.insertBefore(settings, header.querySelector(".tool"))
  }
}
