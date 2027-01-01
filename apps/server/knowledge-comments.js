import { check, current, field, id, now, requireRole } from './data.js'

// Discussion never modifies the document, version snapshot or dispatch payload.
// An edit appends a row, so it cannot erase the words other readers saw.
export function createKnowledgeComments(db,store) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_comments (
    project TEXT NOT NULL, document TEXT NOT NULL, revision INTEGER NOT NULL,
    comment TEXT NOT NULL, edit INTEGER NOT NULL, author TEXT NOT NULL,
    name TEXT NOT NULL, content TEXT NOT NULL, updatedAt TEXT NOT NULL,
    PRIMARY KEY(project,document,comment,edit),
    FOREIGN KEY(project,document,revision) REFERENCES knowledge_versions(project,document,revision)
  ) STRICT`)
  const activity = db.query('SELECT COUNT(*) seq FROM knowledge_comments WHERE project=?')
  const append = db.query('INSERT INTO knowledge_comments VALUES (?,?,?,?,?,?,?,?,?)')
  const history = db.query(`SELECT comment,revision,edit,author,name,content,updatedAt
    FROM knowledge_comments WHERE project=? AND document=? AND comment=? ORDER BY edit DESC`)
  const page = db.query(`SELECT latest.comment,latest.revision,latest.edit,latest.author,latest.name,
    latest.content,latest.updatedAt,first.rowid cursor
    FROM knowledge_comments first JOIN knowledge_comments latest
      ON latest.project=first.project AND latest.document=first.document AND latest.comment=first.comment
    WHERE first.project=? AND first.document=? AND first.edit=1 AND first.rowid<?
      AND latest.edit=(SELECT MAX(edit) FROM knowledge_comments
        WHERE project=first.project AND document=first.document AND comment=first.comment)
    ORDER BY first.rowid DESC LIMIT 31`)
  const revisions = db.query(`SELECT revision FROM knowledge_versions WHERE project=? AND document=? ORDER BY revision DESC`)
  function read(p,key,data) {
    if (data.comment != null) {
      const edits = history.all(p,key,field(data.comment,'评论编号'))
      check(edits.length,'找不到这条评论。',404)
      return { edits }
    }
    const before = data.before ?? Number.MAX_SAFE_INTEGER
    check(Number.isSafeInteger(before) && before>0,'翻页位置无效。')
    const rows = page.all(p,key,before)
    const comments = rows.slice(0,30)
    return { comments, before: rows.length>30 ? comments.at(-1).cursor : null,
      revisions:revisions.all(p,key).map(row=>row.revision) }
  }
  function command({ projectId:p,user,permissions },path,data) {
    const reading = path==='knowledge/discussion'
    requireRole(permissions,reading?'view':permissions.includes('review')?'review':'dispatch')
    const note = store.get(p,'knowledge',data.id)
    if (reading) return read(p,note.id,data)
    return store.once(p,user.id,path,data,()=>{
      current(note.revision,data.latest)
      check(Number.isSafeInteger(data.revision) && revisions.all(p,note.id).some(row=>row.revision===data.revision),
        '请选择存在的知识版本。',404)
      const content = field(data.content,'评论',4000)
      const comment = data.comment == null ? id() : field(data.comment,'评论编号')
      let edit = 1
      if (data.comment != null) {
        const [last] = history.all(p,note.id,comment)
        check(last,'找不到这条评论。',404)
        check(last.author===user.id,'只能编辑自己的评论。',403)
        current(last.revision,data.revision)
        current(last.edit,data.edit)
        edit += last.edit
      } else check(data.edit == null,'新评论无需指定编辑版本。')
      append.run(p,note.id,data.revision,comment,edit,user.id,user.name,content,now())
      return {comment,edit}
    })
  }
  return {command,activity:p=>activity.get(p).seq}
}
