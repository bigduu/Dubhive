import { button, field, h, hint, select, submit } from "./ui.js"
import { dismiss } from "./popup.js"

export function fieldSettings(ctx, current, workspace=false) {
  dismiss()
  const fields = workspace ? ctx.board.ticketCatalog.fields : (ctx.board.ticketFields || []).filter(f=>!f.shared)
  const type = select("属性类型","type",[["text","文本"],["select","单选"]],current?.type || "text")
  const options = field("选项","options",{maxLength:1400,placeholder:"使用逗号分隔多个选项",value:current?.options.join("，")})
  const toggle = () => {
    options.hidden = type.lastChild.value !== "select"
    options.lastChild.disabled = options.hidden
  }
  type.lastChild.disabled = !!current
  type.lastChild.onchange = toggle
  toggle()
  const operationId = crypto.randomUUID()
  ctx.dialog({
    title:current?"编辑属性":"工单属性", eyebrow:workspace ? "工作空间" : "当前项目",
    fields:[
      !current && fields.length>0 && h("div","row",fields.map(f=>button(f.name,"edit",()=>fieldSettings(ctx,f,workspace),"quiet"))),
      !current && h("h3","","新增属性"),
      field("属性名称","name",{value:current?.name,readOnly:!!current?.shared,maxLength:32,placeholder:"例如，发布环境"}),
      type, options, hint("新建或编辑工单时填写。在显示设置中可选择展示的属性。类型和已有选项将保留。"),
    ],
    actions:[submit(current?"保存属性":"添加属性")], watch:next=>workspace ? next.ticketCatalog.fields : next.ticketFields,
    onSubmit:data=>({path:workspace ? "/workspace/ticket-fields" : "ticket-fields", data:{operationId,
      ...(current && {id:current.id,revision:current.revision}), name:data.get("name"),
      type:type.lastChild.value, options:(data.get("options") || "").split(/[,，]/).map(s=>s.trim()).filter(Boolean)},
      success:"工单属性已保存"}),
  })
}

export function fieldInputs(board, ticket) {
  return (board.ticketFields || []).map(f => {
    const value = ticket?.attributes?.[f.id] || ""
    return f.type==="select" ? select(f.name,f.id,[["","未设置"],...f.options.map(o=>[o,o])],value,false) :
      field(f.name,f.id,{value,optional:true,maxLength:160})
  })
}

export function readFields(board, ticket, values) {
  const next = {}
  let changed = false
  for (const {id} of board.ticketFields || []) {
    const value = values[id]?.trim()
    delete values[id]
    if (value) next[id] = value
    if (value !== (ticket?.attributes?.[id] || "")) changed = true
  }
  if (changed) values.attributes = next
}
