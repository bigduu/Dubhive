import { button, empty, h, hint, icon, stamp, tool } from "./ui.js"
import { projectLabel } from "./workspace-context.js"
import { editor, folderMap, knowledgeHub, preview, searchNotes } from "./knowledge.js"

function privateScope(ctx) {
  const data = ctx.board.privateDocuments
  const state = ctx.filters.privateDocs ??= { term:"", folder:null }
  const folders = folderMap(data)
  const open = (id, refresh=true) => ctx.selectInHub(null,"doc",id,{privateMode:true,refresh})
  const saved = (row,isFolder) => {
    state.term = ""
    state.folder = isFolder ? row.id : row.folderId
    return open(isFolder ? null : row.id,false)
  }
  const scope = {...ctx,privateDocs:{saved}}
  const create = (isFolder=false,parent=null) => editor(scope,folders,isFolder,null,parent)
  return {data,state,folders,scope,open,create}
}

function personalFiles(ctx,topbar,mine,doc) {
  const {data,state,folders,scope,open,create} = mine
  const current = data.knowledge.find(n=>n.id===doc)
  const parent = folders.get(state.folder)
  const up = () => {
    state.term=""
    if (!doc) state.folder=parent?.folderId
    open(null)
  }
  const search = h("input",{type:"search",name:"privateDocs",id:"kb-search",value:state.term,
    placeholder:"搜索私人文档","aria-label":"搜索私人文档"})
  topbar.append(button(doc || parent?"返回目录":"仅自己",doc || parent?"back":"lock",up,"quiet","kb-back"))
  if (!doc) topbar.append(h("label","lib-search",icon("search"),search))
  topbar.append(h("span","grow"))
  if (!doc) topbar.append(tool("新建私人文件夹","folder",()=>create(true,parent?.id)))
  topbar.append(button("新建私人文档","plus",()=>create(false,current?.folderId ?? parent?.id),"primary","new-note"))
  if (doc) return [current ? h("section","kb-reading",preview(scope,folders,current,doc,"仅自己"))
    : empty("lock","找不到私人文档","只可打开自己的文档。",button("返回目录",null,up))]
  const list = h("section","kb-directory")
  const draw = searchNotes(ctx,search,matches=>{
    const term = search.value.trim().toLowerCase()
    const match = item => term ? matches.has(item.id) || item.title.toLowerCase().includes(term) :
      (item.folderId??null)===(parent?.id??null)
    const rows = [...folders.values(),...data.knowledge].filter(match)
    list.replaceChildren(h("div","row kb-breadcrumb",icon("lock"),h("strong","grow truncate",parent?.title??"仅自己"),
      ...(parent ? [tool("编辑私人文件夹","edit",()=>editor(scope,folders,true,parent))] : [])),
      hint("私人文档仅你可见，不参与项目派工。"),
      ...rows.map(row=>{
        const folder=folders.has(row.id)
        return button([icon(folder?"folder":"doc"),h("strong","truncate",row.title),
          h("span","truncate",folders.get(row.folderId)?.title??"仅自己"),h("span","",row.editor),
          h("time","",stamp(row.updatedAt))],null,()=>{
            if (!folder) return open(row.id)
            state.folder=row.id
            state.term=""
            ctx.redraw()
          },"kb-entry")
      }))
    if (!rows.length) list.append(term ? empty("search","没有匹配的私人文档","试试其他关键词。",
      button("清除搜索",null,()=>{state.term="";ctx.redraw()})) :
      empty("lock",parent?"此文件夹为空":"还没有私人文档","在这里记录想法、草稿和个人备忘。",
        button("新建文档","plus",()=>create(false,parent?.id),"primary")))
  },true)
  search.oninput=()=>{state.term=search.value;draw()}
  draw()
  return [list]
}

export function documentsPage(ctx,topbar,rail) {
  const {board} = ctx
  const params = new URL(location.href).searchParams
  const isPrivate = params.get("private")==="1"
  const doc = params.get("doc")
  const mine = privateScope(ctx)
  const recent = (sources,personal) => sources.flatMap(({knowledge,projectId})=>
    knowledge.map(item=>({...item,projectId}))).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,8)
    .map(item=>{
      const p=board.projects.find(p=>p.id===item.projectId)
      const link = button([icon("doc"),h("span","truncate",item.title),
        p && h("small","truncate",projectLabel(p,board.projects))],null,()=>{
        ctx.menu(false)
        if (personal) mine.open(item.id)
        else ctx.selectInHub(item.projectId ?? null,"doc",item.id)
      },"nav-link doc-shortcut")
      link.title = [item.title,p?.name].filter(Boolean).join(" · ")
      if (isPrivate===personal && item.id===doc && (personal || (item.projectId??null)===params.get("project"))) link.setAttribute("aria-current","page")
      return link
    })
  const shared = recent([board.workspaceDocuments],false)
  const restricted = recent(board.documents,false)
  const own = recent([mine.data],true)
  const root = personal=>{
    ctx.menu(false)
    if (personal) {mine.state.folder=null;mine.state.term="";return mine.open(null)}
    delete ctx.filters.documents
    ctx.selectInHub(null,"doc",null)
  }
  ctx.filters.documents ??= {term:"",project:"",folder:null}
  const before = rail.scrollTop
  rail.replaceChildren(
    h("div","rail-head",h("strong","","文档目录"),tool("收起导航","panel",()=>ctx.menu(false))),
    h("div","rail-label doc-section",button("工作区","book",()=>root(false),"quiet"),
      tool("新建工作区文档","plus",()=>editor(ctx,null,false,null,null))),
    ...(shared.length ? shared : [hint("还没有工作区文档")]),
    ...(restricted.length ? [h("div","rail-label doc-section","项目文档"),...restricted] : []),
    h("div","rail-label doc-section",button("仅自己","lock",()=>root(true),"quiet"),
      tool("添加私人文档","plus",()=>mine.create())),
    ...(own.length ? own : [hint("这里的文档仅你可见")]))
  rail.scrollTop=before
  const context={...ctx,newPrivateDocument:()=>mine.create()}
  return isPrivate ? personalFiles(ctx,topbar,mine,doc) : knowledgeHub(context,topbar)
}
