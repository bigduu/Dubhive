import { discussionStore } from './storage/knowledge.js'
import { check, current, field, id, now, requireRole } from './data.js'

// Discussion never modifies the document, version snapshot or dispatch payload.
// An edit appends a row, so it cannot erase the words other readers saw.
export function createKnowledgeComments(db,store) {
  const discussion = discussionStore(db)
  function read(p,key,data) {
    if (data.comment != null) {
      const edits = discussion.history(p,key,field(data.comment,'评论编号'))
      check(edits.length,'找不到这条评论。',404)
      return { edits }
    }
    const before = data.before ?? Number.MAX_SAFE_INTEGER
    check(Number.isSafeInteger(before) && before>0,'翻页位置无效。')
    const rows = discussion.page(p,key,before)
    const comments = rows.slice(0,30)
    return { comments, before: rows.length>30 ? comments.at(-1).cursor : null,
      revisions:discussion.revisions(p,key) }
  }
  function command({ projectId:p,user,permissions },path,data) {
    const reading = path==='knowledge/discussion'
    requireRole(permissions,reading?'view':permissions.includes('review')?'review':'dispatch')
    const note = store.get(p,'knowledge',data.id)
    if (reading) return read(p,note.id,data)
    return store.once(p,user.id,path,data,()=>{
      current(note.revision,data.latest)
      check(Number.isSafeInteger(data.revision) && discussion.hasRevision(p,note.id,data.revision),
        '请选择存在的知识版本。',404)
      const content = field(data.content,'评论',4000)
      const comment = data.comment == null ? id() : field(data.comment,'评论编号')
      let edit = 1
      if (data.comment != null) {
        const [last] = discussion.history(p,note.id,comment)
        check(last,'找不到这条评论。',404)
        check(last.author===user.id,'只能编辑自己的评论。',403)
        current(last.revision,data.revision)
        current(last.edit,data.edit)
        edit += last.edit
      } else check(data.edit == null,'新评论无需指定编辑版本。')
      discussion.append(p,note.id,data.revision,comment,edit,user,content,now())
      return {comment,edit}
    })
  }
  return {command,activity:discussion.activity}
}
