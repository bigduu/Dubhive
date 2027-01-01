import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { createKnowledgeComments } from './knowledge-comments.js'
import { check, current, field, id, now, requireRole } from './data.js'

// Store the latest revision in the board and every revision in its own scope.
export function createKnowledge(db,store) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_versions (
    project TEXT NOT NULL, document TEXT NOT NULL, revision INTEGER NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(project,document,revision)
  ) STRICT`)
  const comments = createKnowledgeComments(db,store)
  const append = db.query('INSERT INTO knowledge_versions VALUES (?,?,?,?)')
  const version = db.query('SELECT body FROM knowledge_versions WHERE project=? AND document=? AND revision=?')
  const versions = db.query(`SELECT revision,json_extract(body,'$.updatedAt') updatedAt,
    json_extract(body,'$.title') title,json_extract(body,'$.editor') editor,
    json_extract(body,'$.restoredFrom') restoredFrom FROM knowledge_versions
    WHERE project=? AND document=? ORDER BY revision DESC`)

  function read(p,key,revision) {
    check(Number.isSafeInteger(revision) && revision>0,'请指定知识版本。')
    const row = version.get(p,key,revision)
    check(row,'该版本不存在。',404)
    return JSON.parse(row.body)
  }

  function save(p,user,path,data) {
    const folder = path === 'knowledge/folders'
    const kind = folder ? 'knowledge-folder' : 'knowledge'
    const prior = data.id == null ? null : store.get(p,kind,data.id)
    if (p===WORKSPACE_SCOPE && prior) {
      check(prior.ownerId===user.id || user.admin,'只有创建者或工作区管理员能修改共享文档或文件夹。',403)
    }
    if (prior) current(prior.revision,data.revision)
    else check(data.revision == null,'新建时无需指定版本。')
    const key = prior?.id ?? id()
    const restoring = path === 'knowledge/restore'
    if (restoring) check(prior,'请选择待恢复的文档。')
    const value = restoring ? read(p,key,data.from) : data
    const title = field(value.title,folder ? '文件夹名称' : '知识标题',160)
    // Restoring the contents should not move the document into an old folder.
    const parentId = restoring || data.folderId === undefined ? prior?.folderId ?? null : data.folderId
    const visited = new Set(folder ? [key] : [])
    let cursor = parentId
    while (cursor !== null) {
      check(!visited.has(cursor),'不能将文件夹移到自身或其下级。',409)
      visited.add(cursor)
      cursor = store.get(p,'knowledge-folder',cursor).folderId
    }
    const row = {id:key,revision:(prior?.revision ?? 0)+1,title,folderId:parentId,editor:user.name,updatedAt:now()}
    if (p===WORKSPACE_SCOPE) Object.assign(row,{projectId:null,ownerId:prior?.ownerId ?? user.id})
    if (folder) {
      check(!store.all(p,kind).some(v=>v.id!==key && v.folderId===parentId && v.title===title),'此位置已有同名文件夹。',409)
    } else {
      check(typeof value.content==='string' && value.content.isWellFormed(),'请填写知识正文。')
      field(value.content,'知识正文',12000)
      check([...value.content].length<=12000,'知识正文最多 12000 个字符。')
      row.content = value.content
      if (restoring) row.restoredFrom = data.from
      append.run(p,key,row.revision,JSON.stringify(row))
    }
    return store.put(p,kind,row)
  }
  function command({projectId:p,user,permissions},path,data) {
    if (path==='knowledge/comment' || path==='knowledge/discussion') {
      return comments.command({projectId:p,user,permissions},path,data)
    }
    if (path === 'knowledge/history') {
      requireRole(permissions,'view')
      const note = store.get(p,'knowledge',data.id)
      return data.revision == null ? {versions:versions.all(p,note.id)} : read(p,note.id,data.revision)
    }
    requireRole(permissions,'manage')
    check(['knowledge','knowledge/restore','knowledge/folders'].includes(path),'此操作不存在。',404)
    const write = () => save(p,user,path,data)
    return data.operationId === undefined ? write() : store.once(p,user.id,path,data,write)
  }
  function publish(scope,user,data) {
    check(data.confirm===true && Object.keys(data).every(k=>['id','operationId','revision','folderId','confirm'].includes(k)),
      '请核对当前版本并确认发布到工作区。')
    return store.once(scope,user.id,'knowledge/publish',data,()=>{
      const note=store.get(scope,'knowledge',data.id)
      current(note.revision,data.revision)
      // Do not forward a private link, internal ticket or local file address.
      const restricted=/(?:file:\/\/|\/api\/(?:me|projects)\/|[?&](?:private|project|ticket|chat|doc|assignment)=)/i
      check(!restricted.test(note.content) && !restricted.test(note.title),
        '请移除私人、项目或本机链接后再发布。',409)
      return save(WORKSPACE_SCOPE,user,'knowledge',{title:note.title,content:note.content,folderId:data.folderId})
    })
  }
  function matches(scope,user,data) {
    const term=field(data.term,'关键词',256).toLocaleLowerCase()
    const rows=data.personal===true
      ? db.query("SELECT id,body FROM entities WHERE kind='knowledge' AND project=?").all(scope)
      : db.query(`SELECT id,body FROM entities WHERE kind='knowledge' AND
        (project=? OR project IN (SELECT projectId FROM access_effective_roles WHERE userId=?))`)
        .all(WORKSPACE_SCOPE,user.id)
    return {ids:rows.filter(r=>JSON.parse(r.body).content.toLocaleLowerCase().includes(term)).map(r=>r.id)}
  }
  return {command,publish,matches,activity:comments.activity}
}
