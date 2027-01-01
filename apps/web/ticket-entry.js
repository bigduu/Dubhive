import { ticketFiles } from "./ticket-files.js"
import { button, h, hint, icon, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { ticketEditor, ticketText } from "./ticket-edit.js"
import { loadedScope, scopeActions, ticketDestinations, contextParams, contextRoot, unscoped } from "./workspace-context.js"

const eligible = b => ticketDestinations(b).filter(p => scopeActions(b, p.id)?.dispatch)
const valueFor = id => unscoped(id) ? "" : id
const scopeFor = value => value === "" ? null : value
const blank = { goals: [], tickets: [], devices: [], bots: [], workflows: [] }
const portable = ["priority", "startDate", "dueDate", "labels"]

export function workspaceTicket(ctx, initialProjectId = null, repeat = false) {
  if (ctx.board.user.guest) return
  const text = ticketText()
  const attachments = ticketFiles(ctx)
  const actor = ctx.board.user.id
  let projects = eligible(ctx.board)
  const initial = projects.find(p => p.id === initialProjectId)
  const project = picker("所属项目", "projectId", [], "", true)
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
  const writing = h("div", "entry-writing", text.title, text.description, text.acceptance)
  writing.oninput = () => {
    action.disabled = !text.title.lastChild.value.trim() && !text.description.lastChild.value.trim()
  }
  writing.oninput()
  const notice = h("div", { className: "ticket-scope-notice", "aria-live": "polite" })
  let form, editor, target, watchKey, serial = 0

  function choices(value) {
    const missing = new Option("重新选择项目", "missing")
    missing.hidden = true
    select.replaceChildren(...(value === undefined ? [missing] : []), ...projects.map(p => new Option(p.name, valueFor(p.id))))
    select.value = valueFor(value) ?? "missing"
    trigger.title = select.selectedOptions[0].label
    select.disabled = projects.length === 1 && select.value === ""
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
    if (board) attachments.target(board.projectId)
    editor = ticketEditor({ ...ctx, board: board ?? blank, filters: {} }, null, text, {attachments})
    const [save] = editor.actions
    action.replaceChildren(save)
    const {owner, status, priority, dueDate, message, plan, more, prior} = editor.controls
    owner.lastChild.options[0].text = "未指派"
    priority.lastChild.options[0].text = "无优先级"
    priority.prepend(icon("levels"))
    const shared = unscoped(board?.projectId)
    owner.lastChild.title = "指派给成员、智能体或工作流"
    text.acceptance.lastChild.placeholder = "添加验收标准（派工时必填）"
    assignee.replaceChildren(owner)
    controls.replaceChildren(...[status, priority, dueDate].filter(Boolean))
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
    if (shared) notice.append(h("span", "row hint", icon("group"), "工作空间所有成员可见"))
  }

  async function load(id) {
    const request = ++serial
    bind(null)
    if (id === undefined) {
      notice.append(hint("原项目已不可用。请重新选择工单的可见范围。"))
      return
    }
    notice.append(hint(unscoped(id) ? "正在读取工作空间…" : "正在读取项目设置…"))
    try {
      const board = await ctx.api("/board?" + new URLSearchParams(contextParams(id)))
      if (!form.isConnected || request !== serial) return
      if (board.user?.id !== actor || !loadedScope(board, id) || !board.permissions.includes("dispatch"))
        throw Error("工单权限已变化。")
      bind(board)
    } catch (err) {
      if (form.isConnected && request === serial)
        notice.replaceChildren(hint(err.message), button("重试", "refresh", () => load(id), "quiet"))
    }
  }

  function sync(next) {
    const available = eligible(next.board)
    if (JSON.stringify(projects) !== JSON.stringify(available)) {
      const id = scopeFor(select.value)
      projects = available
      if (projects.some(p => p.id === id)) choices(id)
      else {
        // Never broaden a private draft to the entire workspace after revocation.
        choices()
        load()
      }
    }
    if (target && loadedScope(next.board, target.projectId) &&
        watchKey !== JSON.stringify(editor.watch(next.board))) {
      const id = target.projectId
      bind(null)
      notice.append(hint("设置有更新，请重新核对工单。"), button("重新读取", "refresh", () => load(id), "quiet"))
    }
  }

  ctx.dialog({
    title: "新建工单", eyebrow: h("span", "row", "DubHive", icon("right")),
    className: "ticket-compose ticket-entry", ticketEntry: true, wide: true, expand,
    fields: [assignee, writing, notice, h("div","entry-row",project,controls,attachments.fields), attachments.files, scope],
    actions: [h("label", "row entry-repeat", createAnother, "连续创建"), action],
    init(el) {
      form = el
      attachments.mount(form)
      choices(initial?.id)
      select.onchange = () => {
        trigger.title = select.selectedOptions[0].label
        load(scopeFor(select.value))
      }
      if (initial && loadedScope(ctx.board, initial.id)) bind(ctx.board)
      else load(initial?.id)
      queueMicrotask(() => text.description.lastChild.focus({ preventScroll: true }))
    },
    watch: next => next.user.id, sync,
    onSubmit(data) {
      if (!target || !form.isConnected || select.value !== valueFor(target.projectId)) throw Error("请先确认工单的可见范围。")
      data.delete("projectId")
      const result = editor.onSubmit(data)
      return { ...result, path: contextRoot(target.projectId) + "/" + result.path,
        reopen: createAnother.checked ? next => workspaceTicket(next, target.projectId, true) : undefined }
    },
  })
}
