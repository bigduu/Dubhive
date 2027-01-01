import { button, h, hint, icon, projectLabel, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { ticketEditor, ticketText } from "./ticket-edit.js"

const eligible = b => b.projects.filter(p => b.projectActions[p.id]?.dispatch)
const blank = { goals: [], tickets: [], devices: [], bots: [], workflows: [] }
const portable = ["priority", "startDate", "dueDate", "labels"]

export function workspaceTicket(ctx, initialProjectId, repeat = false) {
  const text = ticketText()
  const actor = ctx.board.user.id
  let projects = eligible(ctx.board)
  const initial = projects.find(p => p.id === initialProjectId) ?? (projects.length === 1 ? projects[0] : null)
  const project = picker("所属项目", "projectId", [["", "选择项目"]], "", true)
  const select = project.querySelector("select")
  const trigger = project.querySelector("button")
  trigger.prepend(icon("folder"))
  const assignee = h("div", "entry-assignee")
  const controls = h("div", "entry-controls")
  const scope = h("div", "ticket-scope")
  const createAnother = h("input", { type:"checkbox", checked:repeat })
  const action = h("fieldset")
  const expand = tool("展开编辑器", "expand", () => {
    const open = form.closest("dialog").classList.toggle("expanded")
    expand.setAttribute("aria-pressed", String(open))
    expand.setAttribute("aria-label", expand.title = open ? "收起编辑器" : "展开编辑器")
  })
  text.title.lastChild.placeholder = "标题（留空时从描述提取）"
  text.description.lastChild.placeholder = "添加描述…"
  text.acceptance.lastChild.rows = 1
  text.acceptance.lastChild.placeholder = "添加验收标准（派工时必填）"
  const writing = h("div", "entry-writing", text.title, text.description, text.acceptance)
  writing.oninput = () => {
    action.disabled = !text.title.lastChild.value.trim() && !text.description.lastChild.value.trim()
  }
  writing.oninput()
  const notice = h("div", { className: "ticket-scope-notice", "aria-live": "polite" })
  let form, editor, target, watchKey, serial = 0

  function choices(value) {
    select.replaceChildren(new Option("选择项目", ""), ...projects.map(p => new Option(projectLabel(p, projects), p.id)))
    select.options[0].hidden = true
    select.value = value
    trigger.title = select.selectedOptions[0].label
    select.disabled = !projects.length
  }

  // Don't submit the previous destination while typing in the project search.
  project.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) event.preventDefault()
  })

  // The text stays mounted while a request is in flight. Never carry over
  // members, dispatch confirmation, parent/goal/column IDs or custom fields.
  function bind(board) {
    const previous = new FormData(form)
    const expanded = scope.querySelector(".ticket-option")?.open
    const acceptance = text.acceptance.lastChild
    acceptance.oninput = null
    acceptance.required = false
    acceptance.setCustomValidity("")
    text.acceptance.querySelector("small").textContent = "选填"
    target = board
    editor = ticketEditor({ ...ctx, board: board ?? blank, filters: {} }, null, text)
    const [save] = editor.actions
    action.replaceChildren(save)
    const {owner, priority, dueDate, message, plan, more, prior} = editor.controls
    owner.lastChild.options[0].text = "未指派"
    priority.lastChild.options[0].text = "无优先级"
    priority.prepend(icon("levels"))
    owner.lastChild.title = board ? "指派给成员、智能体或工作流" : "选择所属项目后可指派"
    assignee.replaceChildren(owner)
    controls.replaceChildren(priority, dueDate)
    scope.replaceChildren(...[message, plan, more, prior].filter(Boolean))
    for (const key of portable) if (previous.has(key)) form.elements[key].value = previous.get(key)
    if (expanded) more.open = true
    const date = dueDate.lastChild
    date.oninput = () => dueDate.classList.toggle("entry-no-date", !date.value)
    date.oninput()
    editor.init(form)
    if (target) {
      watchKey = JSON.stringify(editor.watch(target))
    } else {
      form.elements.assigneeId.disabled = form.elements.goalId.disabled = save.disabled = true
    }
    notice.replaceChildren()
  }

  async function load(id) {
    const request = ++serial
    bind(null)
    if (!id) return
    notice.append(hint("正在读取项目设置…"))
    try {
      const board = await ctx.api("/board?project=" + encodeURIComponent(id))
      if (!form.isConnected || request !== serial) return
      if (board.user?.id !== actor || board.projectId !== id || !board.permissions.includes("dispatch"))
        throw Error("项目权限已变化。")
      bind(board)
    } catch (err) {
      if (form.isConnected && request === serial)
        notice.replaceChildren(hint(err.message), button("重试", "refresh", () => load(id), "quiet"))
    }
  }

  function firstProject() {
    const name = h("input", { placeholder: "项目名称", maxLength: 100, "aria-label": "项目名称" })
    const error = hint("")
    const create = button("创建项目", "plus", async () => {
      name.disabled = create.disabled = true
      try {
        const added = await ctx.api("/projects", { name: name.value.trim() })
        if (!form.isConnected) return
        if (!projects.some(p => p.id === added.id)) projects.push(added)
        choices(added.id)
        load(added.id)
        ctx.refresh()
      } catch (err) {
        error.textContent = err.message
        name.disabled = create.disabled = false
      }
    }, "light")
    name.oninput = () => { create.disabled = !name.value.trim() }
    name.oninput()
    notice.replaceChildren(hint("暂无可创建工单的项目。可在这里创建一个私人项目，或向项目管理员申请派工权限。"),
      h("div", "row", name, create), error)
  }

  function sync(next) {
    const available = eligible(next.board)
    if (JSON.stringify(projects) !== JSON.stringify(available)) {
      const id = select.value
      projects = available
      if (projects.some(p => p.id === id)) choices(id)
      else {
        choices("")
        load("")
        if (!projects.length) firstProject()
      }
    }
    if (target && target.projectId === next.board.projectId &&
        watchKey !== JSON.stringify(editor.watch(next.board))) {
      const id = target.projectId
      bind(null)
      notice.append(hint("项目设置有更新，请重新核对派工。"), button("重新读取", "refresh", () => load(id), "quiet"))
    }
  }

  ctx.dialog({
    title: "新建工单", eyebrow: h("span", "row", "DubHive", icon("right")),
    className: "ticket-compose ticket-entry", ticketEntry: true, wide: true, expand,
    fields: [assignee, writing, notice, h("div","entry-row",project,controls), scope],
    actions: [h("label", "row entry-repeat", createAnother, "连续创建"), action],
    init(el) {
      form = el
      choices(initial?.id ?? "")
      select.onchange = () => {
        trigger.title = select.selectedOptions[0].label
        load(select.value)
      }
      if (initial && ctx.board.projectId === initial.id) bind(ctx.board)
      else load(select.value)
      if (!projects.length) firstProject()
      queueMicrotask(() => text.description.lastChild.focus({ preventScroll: true }))
    },
    watch: next => next.user.id, sync,
    onSubmit(data) {
      if (!target || !form.isConnected || data.get("projectId") !== target.projectId) throw Error("请先确认工单所属项目。")
      data.delete("projectId")
      const result = editor.onSubmit(data)
      return { ...result, path: "/projects/" + encodeURIComponent(target.projectId) + "/" + result.path,
        reopen: createAnother.checked ? next => workspaceTicket(next, target.projectId, true) : undefined }
    },
  })
}
