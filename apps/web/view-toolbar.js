import { ticketCatalog } from "./ticket-catalog.js"
import { button, h, icon, select, tool } from "./ui.js"
import { filterControls, floating } from "./view-filters.js"
import { defaultDirection, shape, visibleRows, workScopes } from "./view-model.js"
import { saveView, viewActions } from "./saved-views.js"
import { fieldSettings } from "./ticket-fields.js"
import { dismiss } from "./popup.js"

const toggle = (list,id) => list.includes(id) ? list.filter(k=>k!==id) : [...list,id]
function choice(title,name,options,value,commit) {
  const el = select(title,name,Object.entries(options),value).lastChild
  el.setAttribute("aria-label",title)
  el.onchange = () => commit(el.value)
  return el
}
function displayMenu(ctx,change) {
  const { model:m,value:v,layout } = ctx.view
  const p=m.project, board=v.mode==="board", swim=v.mode==="swimlane"
  const table=p?v.mode==="list":v.mode==="table"
  const group=swim?"rows":board?"boardGroup":"group"
  const groups=swim?m.laneOptions:board?m.groups:{none:"不分组",...m.groups}
  const display=tool("显示设置",shape(v.mode),null,"display")
  const menu=h("div","layout-choices view-display")
  const modes=Object.entries(m.modes).map(([key,title])=>{
    const btn=button(h("span","",title),shape(key),()=>layout(key),"layout-option")
    btn.setAttribute("aria-pressed",String(v.mode===key))
    btn.value=key
    return btn
  })
  const line=(name,...elements)=>h("div","display-line",h("span","grow",name),elements)
  const field=(title,name,opts,key,apply=change)=>choice(title,name,opts,v[key],id=>{v[key]=id;apply()})
  const sort=choice("排序","sort",m.order,v.sort,key=>{
    v.sort=key
    v.dir=defaultDirection(key)
    refreshSort()
    change()
  })
  const direction=tool("切换排序方向","sort",()=>{v.dir=v.dir==="asc"?"desc":"asc";refreshSort();change()},"sort-direction")
  function refreshSort() {
    direction.disabled=v.sort==="manual"
    direction.title=v.dir==="asc"?"升序，点击切换为降序":"降序，点击切换为升序"
    direction.replaceChildren(icon(v.dir==="asc"?"up":"down"))
    direction.dataset.dir=v.dir
    sort.value=v.sort
  }
  refreshSort()
  const groupTitle=swim?"泳道分组":"分组"
  const groupName=p?(swim?"projectRows":"projectGroup"):"issueGroup"
  const groupsControl=field(groupTitle,groupName,groups,group,()=>{
    if (swim && m.local) ctx.filters.swim.group=v.rows
    ctx.redraw()
  })
  menu.append(h("div","view-layouts",modes))
  if (m.tab==="issues") menu.append(line("范围",field("工单范围","base",workScopes,"base")))
  if (v.mode!=="timeline") menu.append(line(groupTitle,groupsControl))
  if (!p && board && v.boardGroup==="stage") menu.append(h("p","hint",m.local?"拖入默认流程首步派工。人工审查、打回和最终验收都需确认。":"跨项目阶段仅供查看。进入项目后可拖动交接。"))
  menu.append(line("排序",direction,sort))
  if (!m.project) menu.append(line("显示子工单",h("input",{type:"checkbox",checked:v.children,"aria-label":"显示子工单",onchange:e=>{v.children=e.target.checked;change()}})))
  if (v.mode==="gantt") menu.append(line("时间刻度",field("时间刻度","zoom",{day:"日",week:"周",month:"月"},"zoom")))
  function toggles(title,key,options,negative=false) {
    const box=h("section","display-options")
    function render() {
      const actions=Object.entries(options).map(([id,label])=>{
        const active=v[key].includes(id)!==negative
        const el=button(label,null,()=>{
          v[key]=toggle(v[key],id)
          render()
          change()
        },"property-chip")
        el.setAttribute("aria-pressed",String(active))
        el.dataset.property=id
        return el
      })
      box.replaceChildren(h("h4","",title),h("div","option-cloud",actions))
    }
    render()
    return box
  }
  if (board || swim) {
    const empty=h("input",{type:"checkbox",checked:v.empty,"aria-label":"显示空分组",onchange:e=>{v.empty=e.target.checked;change()}})
    menu.append(line("显示空分组",empty))
    if (swim || v.boardGroup==="status") {
      const options=m.local?Object.fromEntries(ctx.board.boardColumns.filter(c=>!c.hidden).map(c=>[c.id,c.name])):
        Object.fromEntries(m.filters.get("status").options)
      menu.append(toggles("显示列","hidden",options,true))
    }
    menu.append(toggles("卡片属性","props",m.props))
  } else if (table) {
    const panel=h("section","display-options")
    const first=m.defaults.columns[0]
    function columns() {
      const rows=[...v.columns,...Object.keys(m.fields).filter(k=>!v.columns.includes(k))].filter(k=>k!==first)
      panel.replaceChildren(h("h4","","显示列"),...rows.map(k=>{
        const i=v.columns.indexOf(k)
        const move=step=>{v.columns.splice(i,1);v.columns.splice(i+step,0,k);columns();change()}
        return h("div","column-choice",h("label","grow",h("input",{type:"checkbox",checked:i!==-1,"data-key":k,
          onchange:()=>{v.columns=toggle(v.columns,k);columns();change()}}),m.fields[k]),
          i>1 && tool("上移"+m.fields[k],"up",()=>move(-1)),
          i>0 && i<v.columns.length-1 && tool("下移"+m.fields[k],"down",()=>move(1)))
      }))
    }
    columns()
    menu.append(panel)
  } else if (v.mode==="list") menu.append(toggles("列表属性","props",m.props))
  if (m.local && ctx.can("manage")) menu.append(button("工单属性","tag",()=>fieldSettings(ctx),"quiet","ticket-fields"))
  if (!m.project && ctx.board.ticketCatalog && (!m.local || ctx.can("manage")))
    menu.append(button(m.local ? "启用空间目录" : "工单目录","stack",()=>ticketCatalog(ctx,m.local),"quiet","ticket-catalog"))
  if (!ctx.board.user.guest) menu.append(viewActions(ctx))
  return { control:floating(display,menu,true),refreshSort }
}

export function collectionPage(ctx,topbar,draw,extra) {
  const { model:m,value:v,saved,changed }=ctx.view
  const page=h("div","collection-page")
  const content=h("div",m.project?"directory":"ticket-board")
  const filters=filterControls(ctx,change)
  const display=displayMenu(ctx,change)
  const active=h("div","active-view")
  const count=h("span","view-count")
  const strip=h("div","view-strip",active,filters.chips,h("span","grow"),count)
  const save=button("保存视图","plus",()=>saveView(ctx),"save-view")
  const restore=tool("还原视图","refresh",ctx.view.reset,"reset-view")
  strip.append(restore,save)
  function change() {
    const rows=visibleRows(m,v)
    filters.refresh()
    display.refreshSort()
    const dirty=changed()
    active.hidden=!saved
    if (saved) active.replaceChildren(icon(saved.visibility==="shared"?"group":"lock"),h("strong","truncate",saved.name),
      dirty && h("span","view-changed","已修改"),tool("退出视图","cross",()=>{
        const url=new URL(location.href)
        url.searchParams.delete("saved")
        history.replaceState(history.state,"",url)
        ctx.redraw()
      }))
    count.textContent=rows.length+(m.project?" 个项目":" 张工单")
    strip.hidden=!saved && filters.chips.hidden && !dirty
    if (dirty) {
      const update=saved?.canEdit
      save.replaceChildren(icon(update?"check":"plus"),h("span","",update?"保存更改":"保存视图"))
      save.title=update?"保存更改":"保存视图"
      save.onclick=()=>update?saveView(ctx,saved,"edit"):saveView(ctx)
    }
    restore.hidden=!dirty
    save.hidden=!dirty || !!ctx.board.user.guest
    const old=content.querySelector(".lanes")
    const node=draw(rows,filters.clear,change)
    content.replaceChildren(node)
    const lanes=content.querySelector(".lanes")
    if (lanes && old) lanes.scrollLeft=old.scrollLeft
    if (lanes && !old && ctx.tab!=="projects") queueMicrotask(()=>{
      if (!lanes.isConnected || lanes.scrollLeft) return
      const first=lanes.querySelector("[data-ticket]")?.closest(".lane")
      if (first && first.getBoundingClientRect().right>lanes.getBoundingClientRect().right)
        lanes.scrollLeft=first.getBoundingClientRect().left-lanes.getBoundingClientRect().left
    })
  }
  if (m.local) {
    topbar.append(filters.wrap,filters.reset,display.control)
    if (extra) topbar.append(extra)
  } else {
    if (["mine","created","subscribed"].includes(ctx.tab)) topbar.append(choice("我的工单","personalScope",
      { mine:"指派给我",created:"我创建的",subscribed:"已订阅" },ctx.tab,ctx.navigate))
    topbar.append(filters.wrap,filters.find,filters.reset,h("span","grow"),display.control)
    if (!ctx.board.user.guest) topbar.append(m.project?tool("新建项目","plus",ctx.newProject,"add-project"):tool("新建工单","new",ctx.newTicket))
  }
  page.append(strip,content)
  change()
  return [page]
}
