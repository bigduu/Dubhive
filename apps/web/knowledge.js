import { knowledgeIntro, emptyFolder } from "./knowledge-intro.js"
import { discussion } from "./knowledge-comments.js"
import { picker } from "./triage-picker.js"
import { receipt } from "./ticket-edit.js"
import { badge, block, button, empty, field, h, hint, icon, projectLabel, stamp, submit, tool } from "./ui.js"

const byName = (a,b) => a.title.localeCompare(b.title,"zh",{numeric:true})
const ref = item => item ? { id:item.id, revision:item.revision } : {}
function folderPicker(folders,folder,entry,parent) {
  function path(row) {
    const names = []
    while (row) {
      if (folder && entry?.id===row.id) return null
      names.unshift(row.title)
      row = folders.get(row.folderId)
    }
    return names.join(" / ")
  }
  const options = [...folders.values()].map(row=>[row.id,path(row)]).filter(row=>row[1])
    .sort((a,b)=>a[1].localeCompare(b[1],"zh"))
  return picker("所属文件夹","folderId",[["","知识库根目录"],...options],parent ?? "",options.length>6)
}

export function editor(ctx,folders,folder,entry,parent = entry?.folderId,target) {
  const op = receipt()
  const label = folder ? "文件夹" : "知识"
  const {board} = ctx
  const mine = !!ctx.privateDocs
  const hub = ctx.tab==="documents" && !mine
  const canChoose = hub && !entry
  const destinations = board.projects.filter(p=>board.projectActions[p.id].manage)
  const preset = canChoose ? (destinations.length===1 ? destinations[0].id : "") : board.projectId
  const initial = target || preset
  const save = submit(folder?"保存文件夹":entry?"保存新版本":"保存知识")
  const scope = canChoose && picker("所属项目","destination",[["","选择保存位置"],
    ...destinations.map(p=>[p.id,projectLabel(p,board.projects)])],initial,destinations.length>6)
  const destination = h("div","kb-location")
  function setLocation(id,parentId) {
    const tree = canChoose ? folderMap(board.documents.find(d=>d.projectId===id)) : folders
    destination.replaceChildren(folderPicker(tree,folder,entry,parentId))
    destination.hidden = canChoose && !id
    save.disabled = destination.hidden
  }
  setLocation(initial,parent)
  if (scope) scope.onchange=()=>setLocation(scope.lastChild.value)
  const watch = b => {
    if (mine) {
      const scope = b.privateDocuments
      return [scope?.knowledgeFolders,scope?.knowledge.find(d=>d.id===entry?.id)?.revision]
    }
    if (canChoose) return b.documents?.filter(d=>b.projectActions[d.projectId]?.manage)
      .map(d=>[d.projectId,d.knowledgeFolders])
    const source = hub ? b.documents?.find(d=>d.projectId===initial) : b
    return [b.projectActions[initial]?.manage,source?.knowledgeFolders,(folder ? source?.knowledgeFolders : source?.knowledge)?.find(item=>item.id===entry?.id)?.revision]
  }
  ctx.dialog({
    title: (entry ? "编辑" : folder ? "新建" : "添加") + label, wide: !folder,
    fields: [field(folder?"文件夹名称":"知识标题","title",{ maxLength:160,value:entry?.title }),
      canChoose ? h("div","kb-destination",scope,destination) : destination,
      !folder && field("正文","content",{ rows:13,value:entry?.content,placeholder:mine?"记下想法或参考资料":"写下项目约定、背景或参考资料" })],
    watch, eyebrow:mine ? "仅自己 · 不会用于项目派工" : hub && entry ? projectLabel(board.projects.find(p=>p.id===initial),board.projects) : null,
    actions: [save],
    onSubmit: values => {
      const id = canChoose ? values.get("destination") : initial
      if (!mine && !destinations.some(p=>p.id===id)) throw Error("请选择要保存到的项目。")
      values.delete("destination")
      const route = (mine ? "/me/" : hub ? "/projects/"+id+"/" : "") + (folder?"knowledge/folders":"knowledge")
      return { ...op(route,{...ref(entry),...Object.fromEntries(values),folderId:values.get("folderId")||null}),
        success:label+"已保存", after:saved=>{
          if (mine) return ctx.privateDocs.saved(saved,folder)
          if (hub) {
            const state=ctx.filters.documents
            if (state.project && id!==state.project) state.project=id
            if (!entry) state.term=""
            if (folder) {
              state.folder={projectId:id,id:saved.id}
              return ctx.selectInHub(null,"doc",null,{refresh:false})
            }
            if (!entry || saved.folderId!==entry.folderId) state.folder=null
            if (!entry) ctx.selectInHub(id,"doc",saved.id,{refresh:false})
          } else if (!folder) {
            const url = new URL(location.href)
            url.searchParams.set("doc",saved.id)
            history.replaceState(history.state,"",url)
          }
        }}
    },
  })
}

function versions(ctx,note,initial=note.revision) {
  const list = h("div","kb-versions",hint("正在读取版本…"))
  const content = h("article","kb-preview")
  const restore = (ctx.privateDocs || ctx.can("manage")) && submit("恢复为新版本","history")
  const op = receipt()
  let selected, serial = 0
  const request = revision => ctx.api((ctx.privateDocs?"/me":"/projects/"+ctx.board.projectId)+"/knowledge/history",{id:note.id,revision})
  function fail(err) { content.replaceChildren(hint(err.message)) }
  async function open(revision) {
    const ticket = ++serial
    selected = undefined
    if (restore) restore.disabled = true
    for (const row of list.children) row.setAttribute("aria-pressed",row.value===String(revision))
    content.replaceChildren(hint("正在读取…"))
    try {
      const data = await request(revision)
      if (ticket!==serial || !content.isConnected) return
      content.replaceChildren(h("h3","",data.title),h("div","kb-text",data.content))
      selected = data.revision
      if (restore && selected!==note.revision && restore.closest("fieldset")?.querySelector(".error")?.hidden) restore.disabled = false
    } catch(err){ if (ticket===serial) fail(err) }
  }
  ctx.dialog({
    title:"版本历史", eyebrow:note.title, wide:true, className:"kb-dialog",
    fields:[h("div","kb-split",list,content),restore && hint("恢复会新建一个版本，保留当前文件夹和所有历史内容。")],
    watch:b=>(ctx.privateDocs?b.privateDocuments:b).knowledge.find(item=>item.id===note.id)?.revision,
    actions:restore?[restore]:[],
    onSubmit:restore ? ()=> selected && selected!==note.revision && ({...op(ctx.privateDocs?"/me/knowledge/restore":"knowledge/restore",{...ref(note),from:selected}),success:"已恢复为新版本"}) : undefined,
  })
  if (restore) restore.disabled = true
  request().then(data=>{
    if (!list.isConnected) return
    list.replaceChildren(...data.versions.map(row=>{
      const el = button([h("strong","","v"+row.revision+(row.revision===note.revision?" · 当前":"")),
        h("span","hint",[row.editor,stamp(row.updatedAt)].filter(Boolean).join(" · ")),
        row.restoredFrom && h("small","","恢复自 v"+row.restoredFrom)],null,()=>open(row.revision),"kb-version")
      el.value = row.revision
      return el
    }))
    open(initial)
  }).catch(err=>list.replaceChildren(hint(err.message)))
}

export function knowledge(ctx) {
  const {board} = ctx
  const canEdit = ctx.can("manage")
  const folders = folderMap(board)
  const notes = board.knowledge
  const doc = new URL(location.href).searchParams.get("doc")
  const current = notes.find(n=>n.id===doc)
  const state = ctx.filters.knowledge ??= new Map()
  if (!state.has(board.projectId)) state.set(board.projectId,new Set())
  const closed = state.get(board.projectId)
  const tree = h("nav",{"aria-label":"知识目录",className:"kb-tree"})
  const search = h("input",{type:"search",name:"knowledge-"+board.projectId,placeholder:"搜索标题或正文","aria-label":"搜索知识"})
  const add = parent=>editor(ctx,folders,false,null,parent)
  const row = note => {
    const el = button(h("span","truncate",note.title),"doc",()=>ctx.openResource("knowledge","doc",note.id),"kb-item")
    if (note===current) el.setAttribute("aria-current","page")
    el.title=note.title
    return el
  }
  const group = new Map()
  for (const entry of [...folders.values(),...notes].sort(byName)) {
    const key = entry.folderId ?? null
    if (!group.has(key)) group.set(key,[])
    group.get(key).push(entry)
  }
  function nodes(key) {
    return (group.get(key)??[]).map(entry=>{
      if (!folders.has(entry.id)) return row(entry)
      const children = h("div","kb-children")
      const toggle = button([icon("folder"),h("span","truncate",entry.title)],"right",()=>{
        if (closed.has(entry.id)) closed.delete(entry.id)
        else closed.add(entry.id)
        refresh()
      },"kb-item grow")
      function refresh() {
        const expanded = !closed.has(entry.id)
        toggle.setAttribute("aria-expanded",expanded)
        children.hidden = !expanded
        if (expanded && !children.childElementCount) children.append(...nodes(entry.id))
      }
      refresh()
      return h("div","kb-folder",h("div","row",toggle,canEdit && [
        tool("在此添加知识","plus",()=>{ closed.delete(entry.id);add(entry.id) }),
        tool("编辑文件夹","edit",()=>editor(ctx,folders,true,entry))]),children)
    })
  }
  search.oninput = () => {
    const q=search.value.trim().toLowerCase()
    const content=q?notes.filter(n=>(n.title+" "+n.content).toLowerCase().includes(q)).map(row):nodes(null)
    tree.replaceChildren(...(content.length?content:[hint(q?"未找到文档":"还没有文档")]))
  }
  search.oninput()
  const article=preview(ctx,folders,current,doc)
  return [block("项目知识库","派工时按文档选择，已发出的任务保留当时的版本。",
    canEdit && button("新建文件夹","folder",()=>editor(ctx,folders,true),"light","new-folder"),
    canEdit && button("添加知识","plus",()=>add(),"primary","new-note")),
    h("div","kb-split",h("aside","",h("label","view-search",icon("search"),search),tree),article)]
}

export function preview(ctx,folders,current,doc,projectName) {
  const canEdit=!!ctx.privateDocs || ctx.can("manage")
  const article = h("article","kb-preview")
  if (current) {
    const path = []
    for (let f=folders.get(current.folderId);f;f=folders.get(f.folderId)) path.unshift(f.title)
    article.append(h("div","row",h("span","hint grow truncate",[projectName ?? "知识库",...path].join(" / ")),
      button("版本历史","history",()=>versions(ctx,current),"quiet","knowledge-history"),
      canEdit && button("编辑知识","edit",()=>editor(ctx,folders,false,current),"light","edit-note")),
      h("h1","",current.title),h("div","row",badge("v"+current.revision),
        hint([current.editor,stamp(current.updatedAt)].filter(Boolean).join(" · "))),h("div","kb-text",current.content),
      !ctx.privateDocs && discussion(ctx,current,revision=>versions(ctx,current,revision)))
  } else article.append(empty("book",doc?"此项目找不到该文档":ctx.board.knowledge.length?"从目录选择文档":"添加第一份项目知识",
    ctx.board.knowledge.length?"查看正文、编辑记录和历史版本。":"将项目约定和交付要求保存在这里。"))
  return article
}

export const folderMap = data => new Map((data?.knowledgeFolders??[]).map(f=>[f.id,f]))

// A hub row always carries its own project. Only a deep-linked document uses
// the selected board for editing, version history and discussion.
export function knowledgeHub(ctx,topbar) {
  const {board} = ctx
  const state = ctx.filters.documents ??= {term:"",project:"",folder:null}
  const projects = new Map(board.projects.map(p=>[p.id,projectLabel(p,board.projects)]))
  const sources = new Map(board.documents.map(s=>[s.projectId,s]))
  if (!projects.has(state.project)) state.project=""
  const folders = folderMap(sources.get(state.folder?.projectId))
  const folder = folders.get(state.folder?.id)
  if (!folder) state.folder=null
  const doc = new URL(location.href).searchParams.get("doc")
  const back = ()=>ctx.selectInHub(null,"doc",null)
  const manage = id=>board.projectActions[id]?.manage
  const target = doc ? board.projectId : state.folder?.projectId || state.project
  const writable = target ? manage(target) : board.projects.some(p=>manage(p.id))
  const create = isFolder=>editor(ctx,null,isFolder,null,doc ? null : folder?.id,target)
  function actions() {
    topbar.append(h("span","grow"))
    if (!writable) return
    const add = button("添加知识","plus",()=>create(false),"primary","new-note")
    if (!doc) topbar.append(tool("新建文件夹","folder",()=>create(true),"new-folder"))
    topbar.append(add)
  }
  if (doc) {
    const current = board.knowledge.find(note=>note.id===doc)
    topbar.append(button("返回目录","back",back,"quiet","kb-back"))
    actions()
    if (!current) return [empty("book","文档不存在或已无权访问","",button("返回目录",null,back))]
    return [h("section","kb-reading",preview(ctx,folderMap(board),current,doc,projects.get(board.projectId)))]
  }
  if (!board.documents.some(d=>d.knowledge.length || d.knowledgeFolders.length)) {
    return [knowledgeIntro(state,{hasProjects:projects.size>0,writable,create,newProject:ctx.newProject,
      privateCreate:ctx.newPrivateDocument})]
  }
  const scope = picker("筛选项目","project",[["","全部项目"],...board.projects.map(p=>[p.id,projectLabel(p,board.projects)])],
    state.project,projects.size>6)
  scope.classList.add("lib-filter")
  const input = h("input",{type:"search",id:"kb-search",name:"hubSearch",value:state.term,
    "aria-label":"搜索知识",placeholder:"搜索标题、正文或文件夹"})
  const count = h("span",{className:"lib-count","aria-live":"polite"})
  topbar.append(scope,h("label","lib-search",icon("search"),input),count)
  actions()
  const list = h("section",{"aria-label":"知识目录",className:"kb-directory"})
  function openFolder(projectId,id) {
    state.folder=id ? {projectId,id} : null
    state.term=""
    ctx.redraw()
  }
  function directory() {
    const trail=[]
    for (let f=folder;f;f=folders.get(f.folderId)) trail.unshift(f)
    const {projectId}=state.folder
    return h("div","row kb-breadcrumb",
      button("全部文档","back",()=>openFolder(null,null),"quiet"),
      trail.map(f=>[icon("right"),f===folder ? h("strong","truncate",f.title) :
        button(f.title,null,()=>openFolder(projectId,f.id),"quiet truncate")]),
      h("span","grow"),hint(projects.get(projectId)),
      manage(projectId) && tool("编辑文件夹","edit",()=>editor(ctx,folders,true,folder,folder.folderId,projectId)))
  }
  function render() {
    const term=state.term.trim().toLocaleLowerCase()
    const sections=[],notes=[]
    for (const [projectId,source] of sources) {
      if (state.project && projectId!==state.project) continue
      if (!term && folder && projectId!==state.folder.projectId) continue
      const tree=folderMap(source)
      const project=projects.get(projectId)
      function path(item) {
        const names=[]
        for(let f=tree.get(item.folderId);f;f=tree.get(f.folderId)) names.unshift(f.title)
        return [project,...names].join(" / ")
      }
      function match(item,group) {
        if (term) return [item.title,item.content,path(item)].some(s=>s?.toLocaleLowerCase().includes(term))
        // The root lists every document by recency, including nested ones.
        return !group && !folder || (item.folderId??null)===(folder?.id??null)
      }
      for (const f of tree.values()) if (match(f,true)) sections.push({...f,projectId,path:path(f)})
      for (const note of source.knowledge) if (match(note,false)) notes.push({...note,projectId,path:path(note)})
    }
    const row = (item,isFolder)=>{
      const open = ()=>isFolder ? openFolder(item.projectId,item.id) : ctx.selectInHub(item.projectId,"doc",item.id)
      const result = button([icon(isFolder?"folder":"doc"),h("strong","truncate",item.title),
        h("span",{className:"truncate",title:item.path},item.path),
        h("span","truncate",item.editor),h("time","",stamp(item.updatedAt))],null,open,"kb-entry")
      result.dataset.projectId=item.projectId
      result.title=item.title+" · "+item.path
      return result
    }
    const clear=()=>{state.project=state.term="";openFolder(null,null)}
    count.textContent=String(notes.length+sections.length)
    const blank=!sections.length && !notes.length
    list.replaceChildren(...[
      folder && !term && directory(),
      sections.length>0 && h("section","",h("h3","","文件夹"),sections.sort(byName).map(f=>row(f,true))),
      notes.length>0 && h("section","",h("h3","",term?"搜索结果":"最近更新"),
        notes.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(n=>row(n,false))),
      blank && folder && !term ? emptyFolder(folder,writable,create) :
        blank && empty("search","没有匹配的文档","请更换关键词或清除筛选。",button("清除筛选",null,clear))
    ].filter(Boolean))
  }
  input.oninput=()=>{
    state.term=input.value
    if (folder && state.term.trim()) { state.folder=null; ctx.redraw() }
    else render()
  }
  scope.onchange=()=>{state.project=scope.lastChild.value;state.folder=null;ctx.redraw()}
  render()
  return [list]
}
