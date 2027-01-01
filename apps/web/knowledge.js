import { contextRoot } from "./workspace-context.js"
import { knowledgeIntro, emptyFolder } from "./knowledge-intro.js"
import { discussion } from "./knowledge-comments.js"
import { picker } from "./triage-picker.js"
import { receipt } from "./ticket-edit.js"
import { badge, block, button, empty, field, h, hint, icon, projectLabel, stamp, submit, tool } from "./ui.js"

const byName = (a,b) => a.title.localeCompare(b.title,"zh",{numeric:true})
const ref = item => item ? { id:item.id, revision:item.revision } : {}
// Only matching IDs cross the wire. A later search, navigation or permission
// refresh replaces the input and cannot be overwritten by an earlier response.
export function searchNotes(ctx,input,render,personal=false) {
  let generation=0
  return ()=>{
    const key=++generation
    const term=input.value.trim()
    render(new Set())
    if (!term) return
    setTimeout(async()=>{
      if (key!==generation || !input.isConnected) return
      try {
        const result=await ctx.api("/me/knowledge/search",{term,personal})
        if (key===generation && input.isConnected) render(new Set(result.ids))
      } catch (err) {
        if (key===generation && input.isConnected) ctx.toast(err.message)
      }
    },120)
  }
}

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

// Keep workspace links independent from the board selected in memory.
const workspace = null
const personal = Symbol("personal")
const sourceFor = (board,id) => id===workspace ? board.workspaceDocuments : id===personal ? board.privateDocuments :
  id===board.projectId ? board : board.documents?.find(item=>item.projectId===id)
const pathFor = id => (id===personal ? "/me" : contextRoot(id))+"/knowledge"
const activeScope = ctx => ctx.privateDocs ? personal : ctx.tab==="documents" ? ctx.documentScope : ctx.board.projectId
const editable = (board,id,row) => id===workspace ? !row || board.user.admin || row.ownerId===board.user.id :
  id===personal || !!board.projectActions[id]?.manage

export function editor(ctx,folders,folder,entry,parent = entry?.folderId,target) {
  const op = receipt()
  const label = folder ? "文件夹" : "知识"
  const {board} = ctx
  const mine = !!ctx.privateDocs
  const hub = ctx.tab==="documents" && !mine
  const canChoose = hub && !entry
  const destinations = board.projects.filter(p=>editable(board,p.id))
  const initial = target===undefined ? (canChoose ? workspace : activeScope(ctx)) : target
  const save = submit(folder?"保存文件夹":entry?"保存新版本":"保存知识")
  const scope = canChoose && picker("共享范围","destination",[["","工作区 · 所有成员"],
    ...destinations.map(p=>[p.id,projectLabel(p,board.projects)])],initial??"",destinations.length>6)
  const destination = h("div","kb-location")
  const visibility = h("div",{className:"row kb-visibility","aria-live":"polite"})
  function setLocation(id,parentId) {
    const tree = canChoose ? folderMap(sourceFor(board,id)) : folders
    destination.replaceChildren(folderPicker(tree,folder,entry,parentId))
    if (mine) return
    const shared = id===workspace
    const project = destinations.find(p=>p.id===id)
    visibility.replaceChildren(icon(shared?"group":"lock"),hint(shared ?
      "工作区所有成员可见。创建者和工作区管理员可编辑。" :
      "仅「"+projectLabel(project,board.projects)+"」的项目成员可见。"))
    if (hub && !entry) save.textContent=shared ? "共享到工作区" : "保存到项目"
  }
  setLocation(initial,parent)
  if (scope) scope.onchange=()=>setLocation(scope.lastChild.value || workspace)
  const watch = b => {
    if (canChoose) return [b.workspaceDocuments.knowledgeFolders,b.projects
      .filter(p=>editable(b,p.id)).map(p=>[p.id,p.name,sourceFor(b,p.id)?.knowledgeFolders])]
    const source = sourceFor(b,initial)
    const row = (folder ? source?.knowledgeFolders : source?.knowledge)?.find(item=>item.id===entry?.id)
    return [editable(b,initial,row),source?.knowledgeFolders,row?.revision]
  }
  ctx.dialog({
    title: (entry ? "编辑" : folder ? "新建" : "添加") + label, wide: !folder,
    fields: [field(folder?"文件夹名称":"知识标题","title",{ maxLength:160,value:entry?.title }),
      canChoose ? h("div","kb-destination",scope,destination) : destination,
      !mine && visibility,
      !folder && field("正文","content",{ rows:13,value:entry?.content,placeholder:mine?"记下想法或参考资料":"写下团队约定、背景或参考资料" })],
    watch, eyebrow:mine ? "仅自己 · 不会用于项目派工" : null,
    actions: [save],
    onSubmit: values => {
      const id = canChoose ? values.get("destination") || workspace : initial
      if ((canChoose && id!==workspace && !destinations.some(p=>p.id===id)) || !editable(board,id,entry))
        throw Error("请核对共享范围。")
      values.delete("destination")
      return { ...op(pathFor(id)+(folder?"/folders":""),{...ref(entry),...Object.fromEntries(values),folderId:values.get("folderId")||null}),
        success:label+"已保存", after:saved=>{
          if (mine) return ctx.privateDocs.saved(saved,folder)
          if (hub) {
            const state=ctx.filters.documents
            if (state.project!=="" && id!==state.project) state.project=id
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
  const scope = activeScope(ctx)
  const restore = editable(ctx.board,scope,note) && submit("恢复为新版本","history")
  const op = receipt()
  let selected, serial = 0
  const request = revision => ctx.api(pathFor(scope)+"/history",{id:note.id,revision})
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
    watch:b=>sourceFor(b,scope)?.knowledge.find(item=>item.id===note.id)?.revision,
    actions:restore?[restore]:[],
    onSubmit:restore ? ()=> selected && selected!==note.revision && ({...op(pathFor(scope)+"/restore",{...ref(note),from:selected}),success:"已恢复为新版本"}) : undefined,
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
  if (!doc && !folders.size && !notes.length) {
    return [empty("book", canEdit ? "添加第一份项目知识" : "项目还没有文档",
      canEdit ? "仅项目成员可见。派工时可以附上指定版本的文档。" : "管理员添加文档后，你可以在这里查看内容和版本历史。",
      canEdit && h("div","row",
        button("添加知识","plus",()=>editor(ctx,folders,false),"primary","new-note"),
        button("新建文件夹","folder",()=>editor(ctx,folders,true),"light","new-folder")))]
  }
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
  search.oninput = searchNotes(ctx,search,matches=>{
    const q=search.value.trim().toLowerCase()
    const content=q?notes.filter(n=>matches.has(n.id) || n.title.toLowerCase().includes(q)).map(row):nodes(null)
    tree.replaceChildren(...(content.length?content:[hint(q?"未找到文档":"还没有文档")]))
  })
  search.oninput()
  const article=preview(ctx,folders,current,doc)
  return [block("项目知识库","派工时按文档选择，已发出的任务保留当时的版本。",
    canEdit && button("新建文件夹","folder",()=>editor(ctx,folders,true),"light","new-folder"),
    canEdit && button("添加知识","plus",()=>add(),"primary","new-note")),
    h("div","kb-split",h("aside","",h("label","view-search",icon("search"),search),tree),article)]
}

function publish(ctx,note) {
  const op=receipt()
  const folder=folderPicker(folderMap(ctx.board.workspaceDocuments),false,null,null)
  ctx.dialog({title:"发布到工作区",eyebrow:"仅自己 · v"+note.revision,
    fields:[h("strong","",note.title),folder,
      hint("工作区所有成员将看到当前版本的副本。私人原稿和历史版本保留在原处，后续修改不会自动同步。"),
      h("div","kb-preview",h("div","kb-text",note.content))],
    actions:[submit("确认发布副本","check")],
    watch:b=>[b.privateDocuments.knowledge.find(d=>d.id===note.id)?.revision,b.workspaceDocuments.knowledgeFolders],
    onSubmit:values=>({...op("/me/knowledge/publish",{...ref(note),confirm:true,folderId:values.get("folderId")||null}),
      success:"已发布到工作区",after:saved=>{
        delete ctx.filters.documents
        ctx.selectInHub(null,"doc",saved.id,{refresh:false})
      }})})
}

export function preview(ctx,folders,current,doc,projectName) {
  const scope=activeScope(ctx)
  const canEdit=editable(ctx.board,scope,current)
  const article = h("article","kb-preview")
  if (current && current.content===undefined) {
    article.append(hint("正在读取文档…"))
    ctx.api(pathFor(scope)+"/history",ref(current)).then(note=>{
      if (article.isConnected) article.replaceWith(preview(ctx,folders,note,doc,projectName))
    }).catch(err=>article.replaceChildren(hint(err.message)))
    return article
  }
  if (current) {
    const path = []
    for (let f=folders.get(current.folderId);f;f=folders.get(f.folderId)) path.unshift(f.title)
    article.append(h("div","row",h("span","hint grow truncate",[projectName ?? "知识库",...path].join(" / ")),
      ctx.privateDocs && button("发布到工作区","group",()=>publish(ctx,current),"light","publish-note"),
      button("版本历史","history",()=>versions(ctx,current),"quiet","knowledge-history"),
      canEdit && button("编辑知识","edit",()=>editor(ctx,folders,false,current),"light","edit-note")),
      h("h1","",current.title),h("div","row",badge("v"+current.revision),
        hint([current.editor,stamp(current.updatedAt)].filter(Boolean).join(" · "))),h("div","kb-text",current.content),
      !ctx.privateDocs && discussion(ctx,current,revision=>versions(ctx,current,revision),{
        path:pathFor(scope),shared:scope===workspace,source:b=>sourceFor(b,scope)}))
  } else article.append(empty("book",doc?"此项目找不到该文档":ctx.board.knowledge.length?"从目录选择文档":"项目还没有文档",
    ctx.board.knowledge.length?"查看正文、编辑记录和历史版本。":"项目文档仅对项目成员可见。"))
  return article
}

export const folderMap = data => new Map((data?.knowledgeFolders??[]).map(f=>[f.id,f]))

// Project context is optional. A workspace link never borrows the last
// selected project's permissions, document ID, or comments endpoint.
export function knowledgeHub(ctx,topbar) {
  const {board} = ctx
  const state = ctx.filters.documents ??= {term:"",project:"",folder:null}
  const projects = new Map([[workspace,"工作区共享"],...board.projects.map(p=>[p.id,projectLabel(p,board.projects)])])
  const sources = new Map([[workspace,board.workspaceDocuments],...board.documents.map(s=>[s.projectId,s])])
  if (!projects.has(state.project)) state.project=""
  const folders = folderMap(sources.get(state.folder?.projectId))
  const folder = folders.get(state.folder?.id)
  if (!folder) state.folder=null
  const params = new URL(location.href).searchParams
  const doc = params.get("doc")
  const back = ()=>ctx.selectInHub(null,"doc",null)
  const target = doc ? params.get("project") : state.folder ? state.folder.projectId : state.project || workspace
  const writable = editable(board,target)
  const create = isFolder=>editor(ctx,null,isFolder,null,doc ? null : folder?.id,target)
  function actions() {
    topbar.append(h("span","grow"))
    if (!writable) return
    const add = button("添加知识","plus",()=>create(false),"primary","new-note")
    if (!doc) topbar.append(tool("新建文件夹","folder",()=>create(true),"new-folder"))
    topbar.append(add)
  }
  if (doc) {
    const source = sources.get(target)
    const current = source?.knowledge.find(note=>note.id===doc)
    topbar.append(button("返回目录","back",back,"quiet","kb-back"))
    actions()
    if (!current) return [empty("book","文档不存在或已无权访问","",button("返回目录",null,back))]
    return [h("section","kb-reading",preview({...ctx,documentScope:target},folderMap(source),current,doc,projects.get(target)))]
  }
  if (![...sources.values()].some(d=>d.knowledge.length || d.knowledgeFolders.length)) {
    return [knowledgeIntro(state,{create,privateCreate:ctx.newPrivateDocument})]
  }
  const scope = picker("筛选范围","project",[["","全部可见范围"],
    ...[...projects].map(([id,label])=>[id??"shared",label])],state.project??"shared",projects.size>6)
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
      editable(board,projectId,folder) && tool("编辑文件夹","edit",()=>editor(ctx,folders,true,folder,folder.folderId,projectId)))
  }
  const render=searchNotes(ctx,input,matches=>{
    const term=state.term.trim().toLocaleLowerCase()
    const sections=[],notes=[]
    for (const [projectId,source] of sources) {
      if (state.project!=="" && projectId!==state.project) continue
      if (!term && folder && projectId!==state.folder.projectId) continue
      const tree=folderMap(source)
      const project=projects.get(projectId)
      function path(item) {
        const names=[]
        for(let f=tree.get(item.folderId);f;f=tree.get(f.folderId)) names.unshift(f.title)
        return [project,...names].join(" / ")
      }
      function match(item,group) {
        if (term) return matches.has(item.id) || [item.title,path(item)].some(s=>s?.toLocaleLowerCase().includes(term))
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
      if (item.projectId) result.dataset.projectId=item.projectId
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
  })
  input.oninput=()=>{
    state.term=input.value
    if (folder && state.term.trim()) { state.folder=null; ctx.redraw() }
    else render()
  }
  scope.onchange=()=>{
    state.project=scope.lastChild.value==="shared" ? workspace : scope.lastChild.value
    state.folder=null
    ctx.redraw()
  }
  render()
  return [list]
}
