import { button, choice, empty, field, h, hint, icon, select, submit, tool } from "./ui.js"
import { collection, normalize, projectModes, shape, ticketModes, workScopes } from "./view-model.js"
import { dismiss } from "./popup.js"

const scopeNames = { projects: "全部项目", issues: "全部工单", board: "项目工单" }
const builtin = { projects: "全部项目", issues: "全部工单", mine: "我的工作", running: "运行中", subscribed:"已订阅", scheduled: "已预约" }
const names = { projects: "portfolio", issues: "tasks", mine: "person", running: "bot", scheduled: "calendar", subscribed:"star" }
const keyFor = (ctx, part) => "dubhive.views.1/" + ctx.board.user.id + "/" + part
function read(ctx, part) {
  try { return JSON.parse(localStorage.getItem(keyFor(ctx,part))) }
  catch { return null }
}
function put(ctx, part, data) {
  try { localStorage.setItem(keyFor(ctx,part), JSON.stringify(data)) }
  catch { ctx.toast("浏览器未能保存这项偏好。") }
}
export function isCollection(tab) {
  return ["projects","board"].includes(tab) || Object.hasOwn(workScopes,tab)
}
function link(row) {
  const url = new URL(location.href)
  url.search = ""
  url.hash = ""
  if (row.projectId) url.searchParams.set("project",row.projectId)
  if (row.scope !== "projects") url.searchParams.set("view",row.scope)
  url.searchParams.set("saved",row.id)
  return url
}
function updateUrl(ctx) {
  const { value, saved, model } = ctx.view
  const url = new URL(location.href)
  if (saved) url.searchParams.set("saved",saved.id)
  else url.searchParams.delete("saved")
  if (saved || value.mode === model.defaults.mode) url.searchParams.delete("layout")
  else url.searchParams.set("layout",value.mode)
  if (url.href !== location.href) history.replaceState(history.state,"",url)
}

export function viewState(ctx) {
  const { board:b, tab, filters:f } = ctx
  const cache = f.collections ??= new Map()
  const params = new URL(location.href).searchParams
  const requested = params.get("saved")
  const saved = requested && b.savedViews?.find(r => r.id === requested && r.scope === tab &&
    (!r.projectId || r.projectId === b.projectId))
  if (requested && !saved) ctx.toast("视图不存在或当前账号无权查看，已返回默认视图。")
  const included = saved?.sharedProjects && new Set(saved.sharedProjects)
  const m = collection(included ? {...b,projects:b.projects.filter(p=>included.has(p.id)),
    workIndex:b.workIndex.filter(t=>included.has(t.projectId))} : b,tab)
  const key = tab + (m.local ? "/" + b.projectId : "")
  const pref = "default/" + key
  const base = normalize(m, saved ? saved.definition : read(ctx,pref))
  const cacheKey = key + "/" + (saved?.id ?? "")
  let state = cache.get(cacheKey)
  if (!state || f.openSaved || state.revision !== saved?.revision) {
    state = { value:structuredClone(base), revision:saved?.revision, collapsed:new Set() }
    if (!saved && Object.hasOwn(m.modes,params.get("layout"))) state.value.mode = params.get("layout")
    cache.set(cacheKey,state)
  }
  delete f.openSaved
  const value = state.value
  if (m.project && !saved && !state.swimStarted && value.mode==="swimlane") {
    state.swimStarted=true
    value.rows=base.rows
  }
  // Links from goal and status counters are one-shot filters on the project view.
  if (m.local && (f.status !== undefined || f.goalId !== undefined)) {
    const nodes = []
    if (f.status) {
      const column = f.status.startsWith("column:")
      nodes.push({ key:column ? "column" : "status", values:[column ? f.status.slice(7) : f.status], not:false })
    }
    if (f.goalId) nodes.push({ key:"goal",values:[f.goalId === "none" ? "without" : f.goalId],not:false })
    Object.assign(value,{ tree:{ op:"and", nodes }, term:"" })
    if (nodes.length && value.mode === "board") value.boardGroup = "status"
    if (f.mode) value.mode = f.mode
    delete f.goalId
    delete f.status
    delete f.mode
  }
  ctx.view = {
    model:m, value, saved, base, collapsed:state.collapsed,
    changed:() => JSON.stringify(normalize(m,value)) !== JSON.stringify(base),
    remember:() => { put(ctx,pref,normalize(m,value)); ctx.toast("已设为此账号在本机的默认视图。"); ctx.redraw() },
    restore:() => { put(ctx,pref,null); Object.assign(value,structuredClone(m.defaults)); ctx.redraw() },
    reset:() => { Object.assign(value,structuredClone(base)); state.collapsed.clear(); ctx.redraw() },
    layout:mode => { value.mode = mode; ctx.redraw() },
  }
  updateUrl(ctx)
  return ctx.view
}

export function openSaved(ctx,row) {
  dismiss()
  ctx.menu(false)
  if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
  ctx.filters.openSaved = true
  ctx.visit(link(row))
  ctx.activate(row.projectId ?? null,row.scope,false)
}
function replaceActive(ctx,id) {
  const url = new URL(location.href)
  url.searchParams.delete("layout")
  if (id) url.searchParams.set("saved",id)
  else url.searchParams.delete("saved")
  history.replaceState(history.state,"",url)
  ctx.filters.openSaved = true
}
export function saveView(ctx, original, action = "create") {
  dismiss()
  ctx.menu(false)
  const { board:b, view } = ctx
  const edit = action === "edit", copy = action === "copy"
  const scope = original?.scope || view?.model.scope || "issues"
  const projectId = scope === "board" ? original?.projectId || b.projectId : null
  const project = b.projects.find(p => p.id === projectId)
  const canShare = project && b.projectActions[projectId]?.manage
  const useCurrent = !copy && view && (!edit || view.saved?.id === original.id)
  const definition = useCurrent ? normalize(view.model,view.value) : original?.definition ?? {}
  const title = edit ? "保存视图" : copy ? "复制视图" : "新建视图"
  const start = !original && !view
  const location = start && select("位置","location",[
    ["issues","全部工单"],["projects","全部项目"],...b.projects.map(p => [p.id,"项目工单 · "+p.name])],"issues")
  const mode = start && select("布局","mode",Object.entries(ticketModes),"board")
  const managed = b.projects.filter(p => b.projectActions[p.id]?.manage)
  const audience = !projectId && select("可见范围","visibility",
    [["private","仅自己"],["workspace","工作空间成员"],...(managed.length>=2 ? [["shared","共同项目成员"]] : [])],edit ? original.visibility : "private")
  const workspaceHint = hint("共享名称、搜索词与筛选条件。每位成员只看到自己有权查看的结果，工单视图包含无项目工单。")
  const targets = audience && h("fieldset","choices",h("legend","","共享项目"),
    hint("仅同时有权查看所选全部项目的成员可打开。视图只展示勾选项目的数据。共享前请检查筛选值和搜索词。"),
    managed.map(p=>choice("sharedProjects",p.id,edit && original.sharedProjects?.includes(p.id),p.name)))
  function updateAudience() {
    if (!audience) return
    audience.hidden = start && !["projects","issues"].includes(location.lastChild.value)
    audience.lastChild.disabled = audience.hidden
    workspaceHint.hidden = audience.hidden || audience.lastChild.value!=="workspace"
    targets.hidden = targets.disabled = audience.hidden || audience.lastChild.value!=="shared"
  }
  if (audience) audience.lastChild.onchange = updateAudience
  updateAudience()
  if (start) location.lastChild.onchange = () => {
    updateAudience()
    const layouts = location.lastChild.value === "projects" ? projectModes : ticketModes
    mode.lastChild.replaceChildren(...Object.entries(layouts).map(([id,name]) => new Option(name,id)))
  }
  ctx.dialog({
    title, eyebrow:start ? "自定义视图" : project?.name || scopeNames[scope],
    fields:[
      field("视图名称","name",{maxLength:80,placeholder:"例如，本周需要复核",value:edit ? original.name : copy ? (original.name + " 副本").slice(0,80) : ""}),
      location, mode,
      audience || (canShare ? select("可见范围","visibility",[["private","仅自己"],["shared","项目成员"]],edit ? original.visibility : "private") : hint("仅自己可见")), targets, audience && workspaceHint,
      useCurrent && hint("同时保存布局、搜索词、筛选、排序、分组和显示属性。"),
      canShare && hint("共享后，项目成员可以查看筛选条件和搜索词。")
    ],
    actions:[submit(edit ? "保存更改" : "创建视图",null,"","primary")],
    watch: edit ? next => next.savedViews.find(r=>r.id===original.id)?.revision : undefined,
    onSubmit:form => {
      const name = form.get("name").trim()
      if (!name) throw new Error("请填写视图名称。")
      const data = { name, definition, visibility:form.get("visibility") || "private" }
      if (audience && data.visibility==="shared") {
        data.sharedProjects=form.getAll("sharedProjects")
        if (data.sharedProjects.length<2) throw new Error("请至少选择两个项目。")
      }
      const target = form.get("location")
      if (edit) data.revision = original.revision
      else if (start) {
        data.scope = ["projects","issues"].includes(target) ? target : "board"
        data.projectId = data.scope === "board" ? target : null
        data.definition = { mode:form.get("mode") }
      } else Object.assign(data,{scope,projectId})
      let createdId
      return { path:edit ? "/views/"+original.id : "/views", data, success:edit ? "视图已更新" : "视图已创建",
        after:result => {
          createdId = result.id
          if (useCurrent && scope === ctx.tab) replaceActive(ctx,result.id)
        },
        reopen:fresh => {
          if (!useCurrent && !start && !edit) return
          if (fresh.tab !== scope || start) {
            const row = fresh.board.savedViews.find(v => v.id === createdId)
            if (row) openSaved(fresh,row)
          }
        },
      }
    },
  })
}

function remove(ctx,row) {
  dismiss()
  ctx.dialog({ title:"删除视图", fields:[h("p","","删除「"+row.name+"」？项目和工单将保持原样。")],
    actions:[submit("删除视图","trash","","danger")],
    watch:b => b.savedViews.find(v=>v.id===row.id)?.revision,
    onSubmit:() => ({ path:"/views/"+row.id+"/delete", data:{ revision:row.revision }, success:"视图已删除",
      after:()=> { if (ctx.view?.saved?.id === row.id) replaceActive(ctx,null) } }),
  })
}
function copyLink(ctx,row) {
  dismiss()
  navigator.clipboard.writeText(link(row).href).then(()=>ctx.toast("已复制视图链接"),()=>ctx.toast("无法写入剪贴板。"))
}

export function viewActions(ctx) {
  const { saved, reset, restore, remember } = ctx.view
  const item = (name,glyph,fn) => button(name,glyph,fn,"nav-link")
  return h("div","view-actions",
    saved?.canEdit && item("保存更改","check",()=>saveView(ctx,saved,"edit")),
    item(saved ? "另存为新视图" : "保存为新视图","plus",()=>saveView(ctx)),
    saved && item("复制视图链接","copy",()=>copyLink(ctx,saved)),
    !saved && item("设为本机默认","star",remember),
    item(saved ? "还原已保存的设置" : "恢复初始设置","refresh",saved ? reset : restore),
    saved?.canEdit && item("删除视图","trash",()=>remove(ctx,saved)),
    item("全部视图","stack",()=>ctx.navigate("views")))
}
function ordered(ctx) {
  const pref = read(ctx,"sidebar") || {}
  const order = Array.isArray(pref.order) ? pref.order : []
  const hidden = new Set(Array.isArray(pref.hidden) ? pref.hidden : [])
  const rows = [...Object.entries(builtin).map(([id,name])=>({id,name,builtIn:true})),...(ctx.board.savedViews || [])]
  const pos = id => order.includes(id) ? order.indexOf(id) : Infinity
  rows.sort((a,b)=>pos(a.id)-pos(b.id))
  function update() {
    put(ctx,"sidebar",{hidden:[...hidden],order:rows.map(r=>r.id)})
    ctx.redraw()
  }
  return { rows, hidden, update }
}
const glyph = r => r.builtIn ? names[r.id] : shape(normalizeMode(r))
function normalizeMode(row) {
  const modes = row.scope === "projects" ? projectModes : ticketModes
  const mode = row.definition.mode
  return Object.hasOwn(modes,mode) && typeof mode === "string" ? mode : "list"
}
const go = (ctx,r) => r.builtIn ? ctx.navigate(r.id) : openSaved(ctx,r)
export function sidebarViews(ctx,nav) {
  const { rows,hidden } = ordered(ctx)
  return rows.filter(r=>!hidden.has(r.id)).map(r=>{
    if (r.builtIn) return nav(r.id)
    const el = button(h("span","truncate",r.name),glyph(r),()=>go(ctx,r),"nav-link")
    el.title = [ctx.board.projects.find(p=>p.id===r.projectId)?.name || scopeNames[r.scope],r.name].join(" · ")
    el.dataset.saved = r.id
    if (ctx.view?.saved?.id===r.id) el.setAttribute("aria-current","page")
    return el
  })
}

export function allViews(ctx,topbar) {
  const { rows,hidden,update } = ordered(ctx)
  const projects = new Map(ctx.board.projects.map(p => [p.id,p.name]))
  const terms = h("input",{type:"search","aria-label":"搜索视图",placeholder:"搜索视图",value:ctx.filters.viewTerm || "",oninput:()=>{ ctx.filters.viewTerm=terms.value;draw() }})
  topbar.append(h("span","grow"), h("label","view-search",icon("search"),terms),tool("新建视图","plus",()=>saveView(ctx),"new-saved-view"))
  const area = h("div","view-library")
  function draw() {
    const visible = rows.filter(r=>[r.name,projects.get(r.projectId)].join(" ").toLowerCase().includes(terms.value.trim().toLowerCase()))
    const line = (r) => {
      const index = rows.indexOf(r)
      const move = step => {
        rows.splice(index,1)
        rows.splice(index+step,0,r)
        update()
      }
      const pin = tool(hidden.has(r.id) ? "添加到侧边栏" : "从侧边栏移除","star",()=>{
        if (hidden.has(r.id)) hidden.delete(r.id)
        else hidden.add(r.id)
        update()
      })
      pin.setAttribute("aria-pressed",String(!hidden.has(r.id)))
      const name = projects.get(r.projectId) || scopeNames[r.scope] || "工作空间"
      return h("div",{className:"saved-row","data-view-id":r.id},
        button(h("span","truncate",r.name),glyph(r),()=>go(ctx,r),"saved-title"),
        h("span",{className:"truncate",title:name},name),
        h("span","",r.builtIn?"内置":r.sharedProjects?"共同项目成员":r.visibility==="workspace"?"工作空间成员":r.visibility==="shared"?"项目成员":"仅自己"),
        h("span","",!r.builtIn && (r.ownerId===ctx.board.user.id ? "我" : r.projectId ? "项目成员" : "工作空间成员")),
        h("div","saved-controls",
          !r.builtIn && tool("复制链接","copy",()=>copyLink(ctx,r)),
          !r.builtIn && tool("复制视图","stack",()=>saveView(ctx,r,"copy")),
          r.canEdit && tool("编辑视图","edit",()=>saveView(ctx,r,"edit")),
          r.canEdit && tool("删除视图","trash",()=>remove(ctx,r)),
          index>0 && tool("上移","up",()=>move(-1)),
          index<rows.length-1 && tool("下移","down",()=>move(1)),pin))
    }
    area.replaceChildren(h("div","saved-row saved-head",["名称","位置","可见范围","所有者","侧边栏"].map(l=>h("span","",l))),
      ...visible.map(line))
    if (!visible.length) area.append(empty("search","没有匹配的视图",null,
      button("清除搜索","refresh",()=>{
        terms.value = ctx.filters.viewTerm = ""
        draw()
        terms.focus()
      })))
  }
  draw()
  return [area]
}
