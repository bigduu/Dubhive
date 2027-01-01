import { badge, button, field, h, hint, stamp, submit, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { receipt } from "./ticket-edit.js"

export function discussion(ctx,note,viewVersion,{path,shared,source}) {
  const read = data => ctx.api(path+"/discussion",{id:note.id,...data})
  const allowed = shared || ctx.can("dispatch") || ctx.can("review")
  const list = h("div","kb-comments")
  const footer = h("div","row",hint("正在读取评论…"))
  let revisions = [note.revision]
  function edit(row) {
    const op = receipt()
    ctx.dialog({
      eyebrow: note.title,
      title: row ? "编辑评论" : "发表评论",
      fields:[
        row ? badge("v"+row.revision) : picker("讨论版本","revision",revisions.map(r=>[String(r),"v"+r+(r===note.revision?" · 当前":"")]),String(note.revision),revisions.length>6),
        field("评论","commentBody",{rows:5,maxLength:4000,value:row?.content,placeholder:"写下问题、建议或需要确认的内容"}),
        hint((shared?"工作区所有成员":"项目成员")+"可见，保留编辑历史。评论不会随派工发给智能体。")],
      watch:b=>source(b)?.knowledge.find(n=>n.id===note.id)?.revision,
      actions:[submit(row?"保存评论":"发表评论")],
      onSubmit:values=>({...op(path+"/comment",{id:note.id,latest:note.revision,
        revision:row?.revision??Number(values.get("revision")),content:values.get("commentBody"),
        ...(row && {comment:row.comment,edit:row.edit})}),success:row?"评论已更新":"评论已发表"})
    })
  }
  function history(row) {
    const content = h("div","",hint("正在读取…"))
    const wrap = h("details","",h("summary","","编辑历史 · "+row.edit),content)
    wrap.ontoggle = async ()=>{
      if (!wrap.open) return
      try {
        const {edits} = await read({comment:row.comment})
        content.replaceChildren(...edits.map(entry=>h("div","kb-comment",
          hint("第 "+entry.edit+" 版 · "+stamp(entry.updatedAt)),h("div","kb-text",entry.content))))
      } catch(err) { content.replaceChildren(hint(err.message)) }
    }
    return wrap
  }
  function comment(row) {
    return h("div","kb-comment",h("div","row",
      h("strong","truncate",row.name),button("v"+row.revision,null,()=>viewVersion(row.revision),"quiet"),
      hint(stamp(row.updatedAt)),h("span","grow"),
      allowed && row.author===ctx.board.user.id && tool("编辑评论","edit",()=>edit(row))),
      h("div","kb-text",row.content),row.edit>1 && history(row))
  }
  async function load(before) {
    footer.replaceChildren(hint("正在读取评论…"))
    try {
      const data = await read({before})
      if (!list.isConnected) return
      revisions = data.revisions
      list.append(...data.comments.map(comment))
      footer.replaceChildren()
      if (data.before) footer.append(button("更早的评论",null,()=>load(data.before),"quiet"))
      if (!list.childElementCount) footer.append(hint("暂无评论"))
    } catch(err) { footer.replaceChildren(hint(err.message),button("重试","refresh",()=>load(before))) }
  }
  load()
  return h("section","kb-discussion",h("div","row",h("h3","grow","文档讨论"),
    allowed && button("发表评论","chat",()=>edit(),"light","new-doc-comment")),list,footer)
}
