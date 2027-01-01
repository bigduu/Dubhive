import { button, field, h, hint, select, submit, tool } from "./ui.js"
import { loadedScope, scopeActions, unscoped } from "./workspace-context.js"
import { priorities } from "./project-profile.js"
import { receipt } from "./ticket-edit.js"

let undo
function undoButton(ctx) {
  const record = undo
  if (!record || record.actor !== ctx.board.user.id || (ctx.view.model.local && !record.projects.includes(ctx.board.projectId))) return null
  const op = receipt()
  return button("撤销上次编辑", "back", ()=>ctx.dialog({
    title:"撤销"+fields[record.key]+"更改", eyebrow:record.changed+" 张工单",
    fields:[hint("仅恢复修改前的字段值，不会重新启动智能分配。如有工单已变化，整批保留现状。")],
    actions:[submit("确认撤销")],
    onSubmit:()=>({...op("/tickets/undo",{undo:record.undo}),success:"已撤销工单更改",after:()=>{undo=null}}),
  }),"quiet","undo-table-edit")
}

const fields = { priority:"优先级",startDate:"开始日期",dueDate:"截止日期",labels:"标签",assigneeId:"负责人",goalId:"目标" }
export const editableCells = { priority:"priority",startDate:"startDate",dueDate:"dueDate",labels:"labels",assignee:"assigneeId",goal:"goalId" }
function cellEditor(ctx,items,initial) {
  const row=items.length===1?items[0]:null
  const local=ctx.view.model.local || items.every(t=>loadedScope(ctx.board,t.projectId))
  const unassigned=items.some(t=>unscoped(t.projectId))
  const keys=Object.entries(fields).filter(([k])=>(local || !k.endsWith("Id")) && !(unassigned && k==="goalId"))
  const what=select("修改字段","key",keys,initial || "priority")
  const control=h("div")
  const set=()=>{
    const key=what.lastChild.value, title=fields[key]
    const original=row?.[key]
    if (key==="priority") control.replaceChildren(select(title,"next",Object.entries(priorities),original || "none"))
    else if (key==="assigneeId" || key==="goalId") {
      const opts=key==="assigneeId"?[["","未指派"],...ctx.board.members.map(m=>[m.id,m.name])]:
        [["","未归类"],...ctx.board.goals.map(g=>[g.id,g.title])]
      control.replaceChildren(select(title,"next",opts,original || "",false))
    } else if (key==="labels") {
      const mode = select("标签操作","labelMode",[["add","添加"],["remove","移除"],["replace","全部替换"]],row?"replace":"add")
      const tags = field("标签","next",{value:original?.join("，"),optional:true,placeholder:"多个标签用逗号分隔"})
      const info = hint("")
      function explain() {
        const replace=mode.lastChild.value==="replace"
        tags.lastChild.required=!replace
        info.textContent=replace?"替换所有标签，留空将清除全部标签。":"保留其他标签。"
      }
      mode.lastChild.onchange=explain
      explain()
      control.replaceChildren(!row && mode,tags,info)
    } else control.replaceChildren(field(title,"next",{type:"date",value:original||"",optional:true}))
  }
  what.lastChild.onchange=set
  set()
  const op=receipt()
  const rows=items.map(({projectId,id,version})=>({projectId,id,version}))
  const ids=new Set(rows.map(r=>r.id))
  ctx.dialog({
    title:initial?"编辑"+fields[initial]:"批量编辑 "+items.length+" 张工单",
    eyebrow:row ? row.code+" · "+row.project : "已选择 "+rows.length+" 张工单",
    fields:[row && h("strong","",row.title),!initial && what,control,
      ctx.board.triage.some(t=>ids.has(t.id) && t.routingMode) && hint("修改待分配工单将接管它当前的智能分配。")],
    actions:[submit("保存更改")],
    watch:b=>b.workIndex.filter(t=>ids.has(t.id)).map(t=>[t.id,t.version,t.status,scopeActions(b,t.projectId)?.dispatch]),
    onSubmit:form=>{
      const key=initial || form.get("key")
      const text=form.get("next")
      const value=key==="labels"?[...new Set(text.split(/[,，]/).map(x=>x.trim()).filter(Boolean))]:text || null
      return {...op("/tickets/edit",{rows,key,value,offerUndo:true,...(form.has("labelMode") && {labelMode:form.get("labelMode")})}),success:"已更新 "+rows.length+" 张工单",
        after:result=>{if (result.undo) undo={...result,actor:ctx.board.user.id,key,projects:[...new Set(rows.map(r=>r.projectId))]}}}
    }
  })
}

export function csvCell(raw) {
  let text=String(raw??"")
  if (/^\s*[=+@\-]/.test(text)) text="'"+text
  return '"'+text.replaceAll('"','""')+'"'
}

export function tableTools(ctx,items,table) {
  const {value:v,model:m}=ctx.view
  const selected=new Set()
  const inputs=[]
  const header=h("input",{type:"checkbox","aria-label":"选择全部可见工单"})
  const editable=r=>!!scopeActions(ctx.board,r.projectId)?.dispatch && r.status==="backlog"
  const count=h("span","hint")
  const edit=button("批量编辑","edit",()=>cellEditor(ctx,items.filter(r=>selected.has(r.id))),"quiet")
  const cancel=tool("取消选择","cross",()=>selectAll(false))
  function refresh() {
    header.checked=selected.size===items.length
    header.indeterminate=!!selected.size && !header.checked
    const disabled=selected.size>100 || items.some(r=>selected.has(r.id) && !editable(r))
    edit.hidden=cancel.hidden=!selected.size
    edit.disabled=disabled
    count.textContent=selected.size ? "已选 "+selected.size+(disabled?" · 每次最多编辑 100 张有权限的待办":"") : ""
    for (const el of inputs) {
      el.checked=selected.has(el.value)
      el.closest(".view-tr")?.classList.toggle("checked",el.checked)
    }
  }
  function selectAll(on) {
    selected.clear()
    if (on) for (const row of items) selected.add(row.id)
    refresh()
  }
  header.onchange=()=>selectAll(header.checked)
  function checkbox(r) {
    const box=h("input",{type:"checkbox",value:r.id,"aria-label":"选择 "+r.code+" "+r.title,
      onchange:()=>{ if (box.checked) selected.add(r.id);else selected.delete(r.id);refresh() }})
    inputs.push(box)
    return h("label","select-row",box)
  }
  function exportRows() {
    const out=[v.columns.map(k=>csvCell(m.fields[k])).join(",")]
    for (const row of table.querySelectorAll(".view-tr")) {
      if (selected.size && !selected.has(row.dataset.ticket)) continue
      out.push(Array.from(row.querySelectorAll("[data-field]"),el=>csvCell(el.dataset.csv ?? el.textContent)).join(","))
    }
    const url=URL.createObjectURL(new Blob(["\ufeff"+out.join("\r\n")],{type:"text/csv;charset=utf-8"}))
    const anchor=h("a",{href:url,download:m.project?"项目.csv":"工单.csv"})
    anchor.click()
    setTimeout(()=>URL.revokeObjectURL(url),1500)
  }
  const controls=h("div","table-actions",count,cancel,edit,!m.project && undoButton(ctx),h("span","grow"),button("导出 CSV","download",exportRows,"quiet"))
  refresh()
  function action(r,k) {
    const key=editableCells[k]
    if (!key || !editable(r) || (key==="goalId" && unscoped(r.projectId)) || (key.endsWith("Id") && !m.local && !loadedScope(ctx.board,r.projectId))) return
    return ()=>cellEditor(ctx,[r],key)
  }
  return {controls,header,checkbox,action}
}
