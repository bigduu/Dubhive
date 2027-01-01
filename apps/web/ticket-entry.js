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

// A navigation reset replaces filters. Do not write ticket text into browser
// storage or carry dispatch targets, files or confirmations into another form.
const draftsByView = new WeakMap()
function ticketDraft(ctx, text, defaults) {
  const drafts = draftsByView.get(ctx.filters) ?? new Map()
  draftsByView.set(ctx.filters, drafts)
  const fields = Object.values(text).map(field => field.lastChild)
  const prompt = h("div","entry-draft")
  let key, saved
  function clear() {
    if (saved) drafts.delete(saved)
    saved = undefined
    prompt.replaceChildren()
  }
  function capture() {
    if (!key) return
    clear()
    if (fields.some(field => field.value.trim())) {
      drafts.set(key,fields.map(field => field.value))
      saved = key
    }
  }
  function bind(board) {
    key = board && JSON.stringify([board.user.id, board.projectId, defaults])
    prompt.replaceChildren()
    if (!key || !drafts.has(key) || fields.some(field => field.value.trim())) return
    prompt.append(button("恢复文字草稿", "history", () => {
      const values = drafts.get(key)
      fields.forEach((field,i) => { field.value = values[i] })
      fields.forEach(field => field.dispatchEvent(new Event("input",{bubbles:true})))
      text.description.lastChild.focus()
    }, "quiet"), tool("删除文字草稿","trash", () => { drafts.delete(key); prompt.replaceChildren() }))
  }
  return { prompt, bind, capture, clear }
}

// Reuse the same authorized options as the dispatch preview. A shortcut can
// select a target, but can never confirm or submit a dispatch.
function quickAssignees(owner) {
  const select = owner.lastChild
  const visible = Array.from(select.options).filter(o => o.value && !o.matches(":disabled"))
  const groups = [...new Set(visible.map(o => o.parentElement))]
  const top = [...new Set([...groups.map(g => visible.find(o => o.parentElement === g)), ...visible])].slice(0,3)
  const chips = top.map((option,index) => {
    const type = option.value.startsWith("bot:") ? "bot" : option.value.startsWith("workflow:") ? "workflow" : "person"
    const chip = button(h("span", "truncate", option.label.split(" · ")[0]), type, () => {
      if (option.matches(":disabled") || select.matches(":disabled")) return
      select.value = select.value === option.value ? "" : option.value
      select.dispatchEvent(new Event("change", { bubbles:true }))
    }, "entry-pick")
    const chord = "Alt+" + (index+1)
    chip.title = option.label + " · " + chord
    chip.setAttribute("aria-keyshortcuts", chord)
    return chip
  })
  const update = () => chips.forEach((chip,i) => chip.setAttribute("aria-pressed", String(top[i].selected)))
  select.addEventListener("change", update)
  update()
  return chips
}

export function workspaceTicket(ctx, initialProjectId = null, options = {}) {
  if (ctx.board.user.guest) return
  const text = ticketText()
  const attachments = ticketFiles(ctx)
  const actor = ctx.board.user.id
  let projects = eligible(ctx.board)
  const initial = projects.find(p => p.id === initialProjectId)
  const { repeat = false, ...defaults } = options
  const draft = ticketDraft(ctx, text, defaults)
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
    draft.capture()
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
    select.disabled = !!defaults.parentId || projects.length === 1 && select.value === ""
  }

  // Don't submit the previous destination while typing in the project search.
  project.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) event.preventDefault()
  })

  // The text stays mounted while a request is in flight. Never carry over
  // members, dispatch confirmation, parent/goal/column IDs or custom fields.
  function bind(board, seed = {}) {
    const previous = new FormData(form)
    const expanded = scope.querySelector(".ticket-option")?.open
    const acceptance = text.acceptance.lastChild
    acceptance.oninput = null
    acceptance.required = false
    acceptance.setCustomValidity("")
    text.acceptance.querySelector("small").textContent = "选填"
    editor = ticketEditor({ ...ctx, board: board ?? blank, filters: {} }, null, text, { ...seed, attachments })
    target = board
    draft.bind(board)
    if (board) attachments.target(board.projectId)
    const [save] = editor.actions
    action.replaceChildren(save)
    const {owner, status, priority, dueDate, message, plan, more, prior} = editor.controls
    owner.lastChild.options[0].text = "未指派"
    priority.lastChild.options[0].text = "无优先级"
    priority.prepend(icon("levels"))
    status?.prepend(icon("clock"))
    const shared = unscoped(board?.projectId)
    owner.lastChild.title = "指派给成员、智能体或工作流"
    text.acceptance.lastChild.placeholder = "添加验收标准（派工时必填）"
    assignee.replaceChildren(owner, ...quickAssignees(owner))
    const labels = more.querySelector("[name=labels]")
    const quickTag = button("", "tag", () => {
      more.open = true
      labels.focus()
    }, "entry-tags")
    const caption = h("span", "truncate")
    quickTag.append(caption)
    const showTags = () => {
      const tags = labels.value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
      caption.textContent = tags.length ? tags[0] + (tags.length > 1 ? " +" + (tags.length-1) : "") : "添加标签"
      quickTag.title = tags.join("、") || "添加标签"
    }
    labels.addEventListener("input", showTags)
    more.addEventListener("click", showTags)
    controls.replaceChildren(...[status, project, priority, quickTag, dueDate].filter(Boolean))
    scope.replaceChildren(...[message, plan, more, prior].filter(Boolean))
    for (const key of portable) if (previous.has(key)) form.elements[key].value = previous.get(key)
    showTags()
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
    if (board) notice.append(h("span", "row hint", icon(shared ? "group" : "lock"), shared ? "工作空间所有成员可见" : "仅项目成员可见"))
  }

  async function load(id, seed) {
    const request = ++serial
    bind(null, { priority:seed?.priority })
    if (id === undefined) {
      notice.append(hint("当前项目不可用或你没有建单权限。请重新选择工单的可见范围。"))
      return
    }
    notice.append(hint(unscoped(id) ? "正在读取工作空间…" : "正在读取项目设置…"))
    try {
      const board = await ctx.api("/board?" + new URLSearchParams(contextParams(id)))
      if (!form.isConnected || request !== serial) return
      if (board.user?.id !== actor || !loadedScope(board, id) || !board.permissions.includes("dispatch"))
        throw Error("工单权限已变化。")
      bind(board, seed)
    } catch (err) {
      if (form.isConnected && request === serial)
        notice.replaceChildren(hint(err.message), button("重试", "refresh", () => load(id, seed), "quiet"))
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
      notice.append(hint("设置有更新，请重新核对工单。"), button("重新读取", "refresh", () => load(id, defaults.parentId ? defaults : undefined), "quiet"))
    }
  }

  ctx.dialog({
    title: "新建工单", eyebrow: h("span", "row", "DubHive", icon("right")),
    className: "ticket-compose ticket-entry", ticketEntry: true, wide: true, expand,
    fields: [assignee, draft.prompt, writing, notice, h("div","entry-row",controls), attachments.files, scope],
    actions: [attachments.fields, h("label", "row entry-repeat", createAnother, "连续创建"), action],
    init(el) {
      form = el
      attachments.mount(form)
      choices(initial?.id)
      select.onchange = () => {
        trigger.title = select.selectedOptions[0].label
        load(scopeFor(select.value))
      }
      if (initial && loadedScope(ctx.board, initial.id)) {
        try { bind(ctx.board, defaults) }
        catch (error) { bind(null); notice.append(hint(error.message)) }
      } else load(initial?.id, defaults)
      form.addEventListener("keydown", event => {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.repeat) return
        if (!/^Digit[1-3]$/.test(event.code) || project.contains(event.target)) return
        const chip = assignee.querySelectorAll(".entry-pick")[Number(event.code.at(-1)) - 1]
        if (!chip) return
        event.preventDefault()
        chip.click()
      })
      queueMicrotask(() => text.description.lastChild.focus({ preventScroll: true }))
    },
    watch: next => next.user.id, sync,
    onSubmit(data) {
      if (!target || !form.isConnected || select.value !== valueFor(target.projectId)) throw Error("请先确认工单的可见范围。")
      data.delete("projectId")
      const result = editor.onSubmit(data)
      const nextTicket = { repeat:true, priority:data.get("priority"), columnId:data.get("columnId"),
        parentId:defaults.parentId, goalId:data.get("goalId") }
      return { ...result, after:draft.clear, createdTicket: true, path: contextRoot(target.projectId) + "/" + result.path,
        reopen: createAnother.checked ? next => workspaceTicket(next, target.projectId, nextTicket) : undefined }
    },
  })
}
