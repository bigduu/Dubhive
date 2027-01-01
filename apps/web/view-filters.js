import { button, h, icon, select, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"
import { visibleRows, workScopes } from "./view-model.js"

const rangeName = value => {
  const [,start,end] = value.split(":")
  return (start || "不限") + " 至 " + (end || "不限")
}
function labels(model, rule) {
  const options = model.filters.get(rule.key).options
  return rule.values.map(v => options.get(v) ?? (v.startsWith("range:") ? rangeName(v) : "已不可用"))
}
function chipText(m, node) {
  if (node.nodes) return "（" + node.nodes.map(n=>chipText(m,n)).join(node.op==="or"?" 或 ":" 且 ") + "）"
  return m.filters.get(node.key).title + (node.not?" 不含 ":" · ") + labels(m,node).join("、")
}
function toggle(rule,id) {
  rule.values = rule.values.includes(id) ? rule.values.filter(v=>v!==id) : [...rule.values,id]
}
function setRange(rule,from,to) {
  rule.values = rule.values.filter(v=>!v.startsWith("range:"))
  if (from || to) rule.values.push(["range",from,to].join(":"))
}
function dateInputs(rule,change) {
  const [,start,end] = (rule.values.find(v=>v.startsWith("range:")) || "").split(":")
  const from = h("input",{type:"date",value:start,"aria-label":"起始日期"})
  const to = h("input",{type:"date",value:end,"aria-label":"结束日期"})
  from.onchange = to.onchange = () => {
    to.min = from.value
    from.max = to.value
    if (!from.reportValidity() || !to.reportValidity()) return
    setRange(rule,from.value,to.value)
    change()
  }
  return h("div","rule-range",from,h("span","","至"),to)
}
function checkButtons(field,rule,change,term="") {
  const options = [...field.options]
  for (const id of rule.values)
    if (!field.options.has(id) && !id.startsWith("range:")) options.push([id,"已不可用"])
  return options.filter(([,label])=>label.toLowerCase().includes(term)).map(([id,label])=>{
    const btn = button([h("span","truncate grow",label),h("small","",String(field.counts.get(id)||0)),icon("check")],null,()=>{
      toggle(rule,id)
      btn.setAttribute("aria-checked",String(rule.values.includes(id)))
      change()
    },"rule-option")
    btn.title = label
    btn.setAttribute("role","menuitemcheckbox")
    btn.setAttribute("aria-checked",String(rule.values.includes(id)))
    btn.dataset.option = id
    return btn
  })
}

function compact(node) {
  const nodes = []
  for (const n of node.nodes) {
    if (n.nodes) {
      const nested = compact(n)
      if (nested.nodes.length) nodes.push(nested)
    } else if (n.values.length) nodes.push(n)
  }
  return { op:node.op,nodes }
}
function advanced(ctx,change) {
  dismiss()
  const { model:m,value:v } = ctx.view
  const tree = structuredClone(v.tree)
  const add = parent => parent.nodes.push({ key:"status", values:[], not:false })
  if (!tree.nodes.length) add(tree)
  const content = h("div","advanced-builder")
  const count = h("span","hint")
  const result = () => {
    count.textContent = "匹配 " + visibleRows(m,{...v,tree:compact(tree)}).length + (m.project ? " 个项目" : " 张工单")
  }
  const fields = Array.from(m.filters, ([key,f])=>[key,f.title])
  function block(node,depth,remove) {
    const op = select("匹配条件","condition",[["and","满足全部条件"],["or","满足任一条件"]],node.op).lastChild
    op.onchange = () => { node.op = op.value; result() }
    const line = (child,i)=>{
      const drop = ()=>{ node.nodes.splice(i,1);draw() }
      if (child.nodes) return block(child,depth+1,drop)
      const field = m.filters.get(child.key)
      const dimension = select("字段","dimension",fields,child.key).lastChild
      dimension.onchange = ()=>{ child.key=dimension.value; child.values=[];draw() }
      const negate = select("条件","comparison",[["include","包含"],["exclude","排除"]],child.not?"exclude":"include").lastChild
      negate.onchange = ()=>{ child.not = negate.value==="exclude";result() }
      const values = h("details","advanced-values")
      const summary = h("summary","truncate")
      const sync = ()=>{ summary.textContent=labels(m,child).join("、") || "选择值…";result() }
      values.append(summary,h("div","rule-options",checkButtons(field,child,sync),
        field.date && dateInputs(child,sync)))
      summary.textContent=labels(m,child).join("、") || "选择值…"
      return h("div","rule-line",dimension,negate,values,tool("移除条件","cross",drop))
    }
    return h("section","rule-group",h("div","row",op,h("span","grow"),remove && tool("移除条件组","cross",remove)),
      node.nodes.map(line),h("div","row",
        button("添加条件","plus",()=>{add(node);draw()},"quiet"),
        depth<2 && button("添加条件组","stack",()=>{
          const group = {op:node.op==="and"?"or":"and",nodes:[]}
          add(group)
          node.nodes.push(group)
          draw()
        },"quiet")))
  }
  function draw() { content.replaceChildren(block(tree,0));result() }
  draw()
  ctx.dialog({ title:"高级筛选",wide:true,fields:[content,count],
    actions:[button("取消",null,ctx.closeModal),button("应用筛选","check",()=>{
      v.tree=compact(tree)
      ctx.closeModal()
      change()
    },"primary")] })
}

export function filterControls(ctx,change) {
  const { model:m,value:v } = ctx.view
  const trigger = tool(m.project?"筛选项目":"筛选工单","filter",null,m.project?"filter-projects":"filter-issues")
  const find = tool(m.project?"搜索项目":"搜索工单","search",null,m.project?"find-projects":"find-issues")
  const baseline = ctx.view.saved ? ctx.view.base : m.defaults
  const clear = () => {
    const changedScope = v.base !== baseline.base
    v.term = baseline.term
    v.tree = structuredClone(baseline.tree)
    v.base = baseline.base
    dismiss()
    if (changedScope) ctx.redraw()
    else change()
  }
  const label = ctx.view.saved ? "恢复视图筛选" : "清除筛选"
  const reset = button(h("span","",label),"cross",clear,"clear-query")
  reset.setAttribute("aria-label",label)
  const list = h("div","rule-list")
  const phrase = h("input",{type:"search",maxLength:200,name:m.project?"projectSearch":"ticketSearch",
    placeholder:m.project?"搜索项目或负责人":"搜索工单、编号或负责人","aria-label":find.title,value:v.term})
  const keyword = h("input",{type:"search",placeholder:"按字段或值筛选…","aria-label":"查找筛选项"})
  const menu = h("div","project-filters view-filter-menu",
    h("label","vf-search",icon("search"),phrase),h("label","vf-search",icon("filter"),keyword),list,
    button("高级筛选","stack",()=>advanced(ctx,change),"nav-link rule-advanced"))
  const wrap = floating(trigger,menu)
  const chips = h("div","filter-chips")
  let currentKey = null
  function show(key) {
    currentKey = key
    const field = m.filters.get(key)
    const rule = v.tree.nodes.find(r=>r.key===key) || {key,values:[],not:false}
    const commit = () => {
      if (rule.values.length && !v.tree.nodes.includes(rule)) v.tree.nodes.push(rule)
      if (!rule.values.length) v.tree.nodes = v.tree.nodes.filter(n=>n!==rule)
      change()
    }
    const back = button(field.title,"back",()=>{keyword.value="";home()},"nav-link grow")
    const compare = select("条件","operator",[["include","包含"],["exclude","排除"]],rule.not?"exclude":"include").lastChild
    compare.onchange=()=>{rule.not=compare.value==="exclude";commit()}
    const choices = checkButtons(field,rule,commit,keyword.value.trim().toLowerCase())
    list.replaceChildren(h("div","row rule-header",back,compare), ...choices,
      ...(!choices.length ? [h("p","hint","没有可选值")] : []))
    if (field.date) list.append(dateInputs(rule,commit))
    list.scrollTop=0
  }
  function home() {
    currentKey=null
    const term=keyword.value.trim().toLowerCase()
    const controls=[]
    for (const [key,f] of m.filters) {
      if (term && ![f.title,...f.options.values()].some(x=>x.toLowerCase().includes(term))) continue
      const selected=v.tree.nodes.find(r=>r.key===key)
      const open = () => {
        if (f.title.includes(keyword.value.trim())) keyword.value=""
        show(key)
      }
      const btn=button([h("span","grow",f.title),selected && h("small","",selected.values.length),icon("right")],f.glyph,open,"nav-link")
      btn.dataset.filter=key
      controls.push(btn)
    }
    list.replaceChildren(...controls)
    if (!term) {
      // A quick jump to a single state, alongside the multi-select condition editor.
      const options = [["","快速选择状态"],...m.filters.get("status").options]
      if (m.local) options.push(...[...m.filters.get("column").options].map(([id,name])=>["column:"+id,"列 · "+name]))
      const quick = select("快速选择状态","status",options,"",false).lastChild
      quick.setAttribute("aria-label","快速选择状态")
      quick.onchange=()=>{
        const column=quick.value.startsWith("column:")
        v.tree.nodes=v.tree.nodes.filter(r=>!["status","column"].includes(r.key))
        if (quick.value) v.tree.nodes.push({key:column?"column":"status",values:[column?quick.value.slice(7):quick.value],not:false})
        change()
      }
      list.append(quick)
    } else if (!controls.length) list.append(h("p","hint","未找到筛选项"))
  }
  const refresh = () => {
    phrase.value = v.term
    trigger.classList.toggle("applied",!!v.tree.nodes.length)
    find.classList.toggle("applied",!!v.term)
    const scoped = m.tab === "issues" && v.base !== "issues"
    chips.hidden = !scoped && !v.term && !v.tree.nodes.length
    reset.hidden = v.base === baseline.base && v.term === baseline.term &&
      (!v.tree.nodes.length && !baseline.tree.nodes.length || JSON.stringify(v.tree) === JSON.stringify(baseline.tree))
    chips.replaceChildren()
    if (scoped) chips.append(h("span","rule-chip","范围 · "+workScopes[v.base],
      tool("移除工单范围","cross",()=>{ v.base="issues"; ctx.redraw() })))
    if (v.term) chips.append(button([h("span","truncate",v.term),icon("cross")],"search",()=>{v.term="";change()},"rule-chip"))
    for (const [i,node] of v.tree.nodes.entries()) {
      if (i) chips.append(h("small","",v.tree.op==="and"?"且":"或"))
      const text=chipText(m,node)
      const edit=button(h("span","truncate",text),node.nodes?"stack":m.filters.get(node.key).glyph,()=>{
        if (node.nodes) return advanced(ctx,change)
        if (menu.hidden) trigger.click()
        keyword.value=""
        show(node.key)
      },"rule-open")
      edit.title=text
      chips.append(h("span","rule-chip",edit,tool("移除"+text,"cross",()=>{v.tree.nodes.splice(i,1);change()})))
    }
    if (!currentKey) home()
    return reset.hidden ? null : clear
  }
  trigger.addEventListener("click",()=>{keyword.value="";home()})
  keyword.oninput=()=>currentKey?show(currentKey):home()
  phrase.oninput=()=>{v.term=phrase.value;change()}
  find.onclick=()=>{ if(menu.hidden)trigger.click();phrase.focus();phrase.select() }
  return { wrap,find,reset,chips,refresh }
}

// Position against the viewport, including when the project sidebar is open.
export function floating(trigger,body,end=false) {
  const wrap = popup(trigger,body,"view-pop")
  trigger.addEventListener("click",()=>{
    if (body.hidden) return
    const r=trigger.getBoundingClientRect()
    const x = end ? r.right-body.offsetWidth : r.left
    body.style.left=Math.max(8,Math.min(x,innerWidth-body.offsetWidth-8))+"px"
    body.style.top=r.bottom+5+"px"
    body.style.maxHeight=Math.max(130,innerHeight-r.bottom-16)+"px"
  })
  return wrap
}
