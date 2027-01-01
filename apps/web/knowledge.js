import { discussion } from "./knowledge-comments.js"
import { receipt } from "./ticket-edit.js"
import { badge, block, button, empty, field, h, hint, icon, select, stamp, submit, tool } from "./ui.js"

const byName = (a,b) => a.title.localeCompare(b.title,"zh",{numeric:true})
const ref = item => item ? { id:item.id, revision:item.revision } : {}
function editor(ctx,folders,folder,entry,parent = entry?.folderId) {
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
  const op = receipt()
  const label = folder ? "文件夹" : "知识"
  ctx.dialog({
    title: (entry ? "编辑" : folder ? "新建" : "添加") + label, wide: !folder,
    fields: [field(folder?"文件夹名称":"知识标题","title",{ maxLength:160,value:entry?.title }),
      select("所属文件夹","folderId",[["","知识库根目录"],...options],parent ?? "",false),
      !folder && field("正文","content",{ rows:13,value:entry?.content,placeholder:"写下项目约定、背景或参考资料" })],
    watch: b => [b.knowledgeFolders,(folder ? b.knowledgeFolders : b.knowledge).find(item=>item.id===entry?.id)?.revision],
    actions: [submit(folder?"保存文件夹":entry?"保存新版本":"保存知识")],
    onSubmit: values => ({ ...op(folder?"knowledge/folders":"knowledge",{
      ...ref(entry), ...Object.fromEntries(values), folderId:values.get("folderId")||null
    }), success:label+"已保存", after:saved=>{
      if (folder) return
      const url = new URL(location.href)
      url.searchParams.set("doc",saved.id)
      history.replaceState(history.state,"",url)
    }}),
  })
}

function versions(ctx,note,initial=note.revision) {
  const list = h("div","kb-versions",hint("正在读取版本…"))
  const content = h("article","kb-preview")
  const restore = ctx.can("manage") && submit("恢复为新版本","history")
  const op = receipt()
  let selected, serial = 0
  const request = revision => ctx.api("/projects/"+ctx.board.projectId+"/knowledge/history",{id:note.id,revision})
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
    watch:b=>b.knowledge.find(item=>item.id===note.id)?.revision,
    actions:restore?[restore]:[],
    onSubmit:restore ? ()=> selected && selected!==note.revision && ({...op("knowledge/restore",{...ref(note),from:selected}),success:"已恢复为新版本"}) : undefined,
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
  const folders = new Map((board.knowledgeFolders??[]).map(f=>[f.id,f]))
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
  const article = h("article","kb-preview")
  if (current) {
    const path = []
    for (let f=folders.get(current.folderId);f;f=folders.get(f.folderId)) path.unshift(f.title)
    article.append(h("div","row",h("span","hint grow truncate",["知识库",...path].join(" / ")),
      button("版本历史","history",()=>versions(ctx,current),"quiet","knowledge-history"),
      canEdit && button("编辑知识","edit",()=>editor(ctx,folders,false,current),"light","edit-note")),
      h("h1","",current.title),h("div","row",badge("v"+current.revision),
        hint([current.editor,stamp(current.updatedAt)].filter(Boolean).join(" · "))),h("div","kb-text",current.content),
      discussion(ctx,current,revision=>versions(ctx,current,revision)))
  } else article.append(empty("book",doc?"此项目找不到该文档":notes.length?"从目录选择文档":"添加第一份项目知识",
    notes.length?"查看正文、编辑记录和历史版本。":"将项目约定和交付要求保存在这里。"))
  return [block("项目知识库","派工时按文档选择，已发出的任务保留当时的版本。",
    canEdit && button("新建文件夹","folder",()=>editor(ctx,folders,true),"light","new-folder"),
    canEdit && button("添加知识","plus",()=>add(),"primary","new-note")),
    h("div","kb-split",h("aside","",h("label","view-search",icon("search"),search),tree),article)]
}
