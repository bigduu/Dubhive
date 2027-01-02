import { choice, filterBox, h, hint, icon, submit } from "./ui.js"
import { code } from "./ticket-code.js"
import { receipt } from "./command.js"
import { ticketDraft } from "./ticket-draft.js"
import { ticketDestination } from "./workspace-context.js"

export function childEditor(parent, onCount = () => {}) {
  const count = h("span")
  const input = h("textarea", { rows:parent ? 5 : 3, "aria-label":"子工单标题",
    placeholder:"每行一个标题，可以粘贴多行任务清单" })
  const note = hint("")
  const existing = h("details","child-existing")
  const field = h("details","child-editor",
    h("summary","",icon("stack"), "批量添加子工单", count, icon("chevron")), input, note, existing)
  const titles = () => input.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const selected = () => Array.from(existing.querySelectorAll("input:checked"), el => ({
    id:el.value, version:Number(el.dataset.version),
  }))
  function update() {
    const created = titles().length
    const linked = selected().length
    const size = created + linked
    count.textContent = size ? size + " / 32" : ""
    if (existing.firstChild) existing.firstChild.lastChild.textContent = linked ? "已选 " + linked : ""
    onCount(size)
  }
  input.addEventListener("input", update)
  existing.onchange = update
  field.ontoggle = () => { if (field.open && !parent && !input.value) input.focus() }

  let previous
  function bind(board) {
    // Never carry an existing ticket ID or its title across visibility scopes.
    existing.replaceChildren()
    if (!board || previous !== board.projectId) {
      field.open = !!parent
      input.value = ""
      existing.open = false
    }
    previous = board?.projectId
    note.textContent = ""
    if (board) {
      const automatic = ["suggest","auto"].includes(board.triageSettings?.mode)
      note.textContent = "最多 32 张。新增子工单与父工单可见范围相同，" +
        (automatic ? "将触发自动分配规则。" : "创建后进入待分配。")
      const byId = new Map(board.tickets.map(t => [t.id,t]))
      const excluded = new Set()
      for (let t = parent; t; t = byId.get(t.parentId)) excluded.add(t.id)
      const options = board.tickets.filter(t => t.status === "backlog" && !t.parentId && !excluded.has(t.id))
      if (options.length) {
        const rows = h("div","dependency-list",options.map(t => {
          const row = choice(null,t.id,false,code(t) + " · " + t.title)
          row.firstChild.dataset.version = t.version
          return row
        }))
        const search = filterBox("搜索编号或标题",rows)
        search[0].onkeydown = e => { if (e.key === "Enter") e.preventDefault() }
        existing.append(h("summary","",icon("plus"),"关联已有待办工单",h("span")), ...search)
      }
    }
    existing.hidden = !existing.childElementCount
    update()
  }
  function values() {
    const lines = titles()
    const links = selected()
    const error = lines.length + links.length > 32 ? "一次最多添加 32 张子工单。" :
      lines.some(line => [...line].length > 160) ? "每张子工单标题最多 160 个字符。" :
      new Set(lines).size !== lines.length ? "同一批新增子工单的标题不能重复。" : null
    if (error) {
      field.open = true
      input.focus()
      throw Error(error)
    }
    return [...lines.map(title => ({title})), ...links]
  }
  return {field,input,bind,values}
}

export function batchChildren(ctx, parent) {
  const save = submit("添加子工单")
  const children = childEditor(parent, size => {
    save.disabled = !size
    save.textContent = size ? "添加 " + size + " 张子工单" : "添加子工单"
  })
  const draft = ticketDraft(ctx, {}, {parentId:parent.id, batch:true}, children)
  const board = ctx.board
  const command = receipt()
  ctx.dialog({
    title:"批量添加子工单", eyebrow:ticketDestination(board).name + " · " + code(parent),
    className:"child-dialog", fields:[h("strong","",parent.title), draft.prompt, children.field],
    actions:[save],
    init() { children.bind(board); draft.bind(board) }, dispose:draft.stop,
    watch:next => [next.projectId, next.tickets.find(t => t.id === parent.id)?.version,
      next.triageSettings?.revision, next.triageSettings?.inherited],
    onSubmit() {
      const rows = children.values()
      if (!rows.length) throw Error("请填写子工单标题或选择已有工单。")
      return { ...command("tickets/" + encodeURIComponent(parent.id) + "/children",
        {version:parent.version, routingRevision:board.triageSettings?.revision, children:rows}),
        success:"已添加 " + rows.length + " 张子工单",
        clearDraft:draft.clear, after() { ctx.filters.collapsedChildren?.delete(parent.id) } }
    },
  })
}
