import { button, choice, field, h, hint, select, submit } from "./ui.js"
import { dismiss } from "./popup.js"
import { fieldSettings } from "./ticket-fields.js"

const group = (title,children) => h("fieldset","choices",h("legend","",title),
  children.length ? children : hint("尚未定义"))

export function ticketCatalog(ctx,project) {
  dismiss()
  const {board:b} = ctx
  const {fields,labels,statuses,selected,revision,columnRevision}=b.ticketCatalog
  const op=crypto.randomUUID()
  if (!project) {
    const admin=b.user.admin
    const tags = items=>items.map(item=>h("span","triage-tag",item.name))
    ctx.dialog({
      title:"工单目录",eyebrow:"工作空间",
      fields:[hint("无项目工单直接使用此目录。项目管理员可在看板的显示设置中选择启用范围。"),
        group("工单属性",fields.map(f=>admin ? button(f.name,"edit",()=>fieldSettings(ctx,f,true),"quiet") : hint(f.name))),
        admin && button("管理空间属性","plus",()=>fieldSettings(ctx,null,true),"light"),
        group("标准标签",tags(labels)),group("手动状态",tags(statuses)),
        admin && [select("添加到","kind",[["label","标准标签"],["status","手动状态"]],"label"),
          field("名称","name",{maxLength:24,placeholder:"例如，需产品确认"}),
          hint("手动状态均属于待办。执行、验收等系统状态仍由派工流程控制。")]],
      actions:admin ? [submit("添加到目录")] : [],
      watch:next=>next.ticketCatalog,
      onSubmit:admin ? data=>({path:"/workspace/ticket-catalog",
        data:{operationId:op,revision,columnRevision,name:data.get("name"),kind:data.get("kind")},
        success:"已更新空间目录"}) : undefined,
    })
    return
  }
  const columns=b.boardColumns
  const statusInputs=statuses.map(s=>choice("statuses",s.id,columns.some(c=>c.id===s.id),s.name))
  const initial=select("新工单默认状态","initial",[],"",false)
  function update() {
    const current=initial.lastChild.value || columns.find(c=>c.initial)?.id || "backlog"
    const enabled=statusInputs.filter(input=>input.firstChild.checked).map(input=>input.firstChild.value)
    const manual=columns.filter(c=>c.stage==="backlog" && !c.hidden && !c.shared)
    const shared=statuses.filter(s=>enabled.includes(s.id) && !columns.some(c=>c.id===s.id && c.hidden))
    initial.lastChild.replaceChildren(...[...manual,...shared].map(c=>new Option(c.name,c.id,false,c.id===current)))
  }
  for (const input of statusInputs) input.onchange=update
  update()
  ctx.dialog({
    title:"启用空间目录",eyebrow:b.projects.find(p=>p.id===b.projectId)?.name,
    fields:[hint("本项目可单独启用共享属性、标签建议和手动状态。取消状态会把该列待办移至默认列。"),
      group("属性",fields.map(f=>choice("fields",f.id,selected.fields.includes(f.id),f.name,f.options.join("、")))),
      group("标签建议",labels.map(l=>choice("labels",l.id,selected.labels.includes(l.id),l.name))),
      group("手动状态",statusInputs),initial],
    actions:[submit("保存设置")],watch:next=>[next.ticketCatalog,next.columnRevision],
    onSubmit:data=>({path:"ticket-catalog",data:{operationId:op,revision:selected.revision,columnRevision:b.columnRevision,
      labels:data.getAll("labels"),fields:data.getAll("fields"),statuses:data.getAll("statuses"),initial:data.get("initial")},
      success:"已更新项目工单目录"}),
  })
}
