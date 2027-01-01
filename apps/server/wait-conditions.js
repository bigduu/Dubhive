import { check, current, field } from './data.js'
import { createDispatch } from './dispatch.js'

// Conditions only determine readiness. The caller authorizes and dispatches
// in the same write transaction, using the ordinary dispatch/continue commands.
export function createWaitConditions(db, store, access) {
  // New direct children join the wait. Detaching an unfinished child must not
  // silently satisfy it, even when the project was paused during the edit.
  db.exec(`CREATE INDEX IF NOT EXISTS wait_children ON entities(project,json_extract(body,'$.parentId'))
      WHERE kind='ticket';
    CREATE INDEX IF NOT EXISTS wait_comments ON entities(project,json_extract(body,'$.ticketId'))
      WHERE kind='activity' AND json_extract(body,'$.kind')='comment';
    CREATE TABLE IF NOT EXISTS child_changes (
      project TEXT NOT NULL, parent TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(project,parent)
    ) STRICT;`)
  for (const action of ['UPDATE','DELETE']) {
    const changed = action === 'UPDATE' ? "AND json_extract(OLD.body,'$.parentId') IS NOT json_extract(NEW.body,'$.parentId')" : ''
    db.exec(`CREATE TRIGGER IF NOT EXISTS wait_child_${action} AFTER ${action} ON entities
      WHEN OLD.kind='ticket' AND json_extract(OLD.body,'$.parentId') IS NOT NULL ${changed}
      BEGIN
        INSERT INTO child_changes VALUES(OLD.project,json_extract(OLD.body,'$.parentId'),1)
          ON CONFLICT(project,parent) DO UPDATE SET revision=revision+1;
      END`)
  }
  const children = db.query(`SELECT count(*) total, count(*) FILTER (WHERE json_extract(body,'$.status')='accepted') done
    FROM entities WHERE kind='ticket' AND project=? AND json_extract(body,'$.parentId')=?`)
  const revision = db.query('SELECT revision FROM child_changes WHERE project=? AND parent=?')
  const childRevision = (p, key) => revision.get(p, key)?.revision ?? 0
  const comments = `FROM entities WHERE project=? AND kind='activity'
    AND json_extract(body,'$.kind')='comment' AND json_extract(body,'$.ticketId')=?`
  const cursor = db.query('SELECT id ' + comments + ' ORDER BY rowid DESC LIMIT 1')
  const replies = db.query(`SELECT 1 ${comments} AND rowid>?
    AND json_extract(body,'$.actorId')=? AND (?5 IS NULL OR json_extract(body,'$.replyTo')=?5) LIMIT 1`)
  const position = db.query("SELECT rowid FROM entities WHERE project=? AND kind='activity' AND id=?")
  const step = db.query(`SELECT body FROM entities WHERE kind='assignment' AND project=? AND json_extract(body,'$.ticketId')=?
    AND json_extract(body,'$.workflow.runId')=? AND json_extract(body,'$.workflow.index')=?
    AND json_extract(body,'$.summary') IS NOT NULL ORDER BY rowid DESC LIMIT 1`)
  const { continuation } = createDispatch(db, store, access)

  function member(p, key) {
    check(access.allowed(key,p,'dispatch') || access.allowed(key,p,'review'), '指定成员没有当前项目的评论权限。',409)
    return db.query('SELECT name FROM access_users WHERE id=?').get(key).name
  }

  function source(p, ticket, actor) {
    const latest = store.get(p,'assignment',ticket.assignmentId)
    const selected = continuation(p, ticket, latest, (run, index) => {
      const row = step.get(p,ticket.id,run,index)
      return row && JSON.parse(row.body)
    }, actor)
    check(selected, '当前交付不可续接或仍需人工审查。',409)
    return { id:selected.source.id, sha:latest.git?.head }
  }

  function configure({ projectId:p, user }, input) {
    const ticket = store.get(p,'ticket',input.ticketId)
    current(ticket.version,input.version)
    check(ticket.status === 'backlog' || ticket.status === 'review', '只能等待待办或可续接的待验收工单。',409)
    const rule = { ticketId:ticket.id, version:ticket.version }
    const resume = ticket.status === 'review' && source(p,ticket,user.id)
    if (resume) Object.assign(rule, { assignmentId:resume.id, latestId:ticket.assignmentId, waitActor:user.id })
    if (input.kind === 'children') {
      check(children.get(p,ticket.id).total, '请先为此工单添加子工单。',409)
      return { ...rule, childRevision:childRevision(p,ticket.id) }
    }
    if (input.kind === 'reply') {
      const memberId = field(input.memberId,'指定成员',64)
      const commentId = input.commentId ?? null
      if (commentId !== null) {
        const event = store.get(p,'activity',commentId)
        check(event.kind === 'comment' && event.ticketId === ticket.id,'请选择此工单下的评论。',409)
      }
      // Store a stable activity id. Timestamps can tie, and SQLite may
      // renumber implicit rowids during maintenance between polling cycles.
      return { ...rule, memberId, memberName:member(p,memberId), commentId,
        commentCursor:cursor.get(p,ticket.id)?.id ?? null }
    }
    check(input.kind === 'ci', '不支持的等待条件。')
    check(resume?.sha, 'CI 等待需要可续接的 Git 交付。',409)
    current(resume.sha,input.sha)
    return { ...rule, sha:resume.sha }
  }

  function evaluate(p, rule) {
    const ticket = store.get(p,'ticket',rule.ticketId)
    current(ticket.version,rule.version)
    if (rule.latestId) {
      current(ticket.status,'review')
      current(ticket.assignmentId,rule.latestId)
      const resume = source(p,ticket,rule.waitActor)
      current(resume.id,rule.assignmentId)
      if (rule.kind === 'ci') {
        check(rule.sha && resume.sha === rule.sha, '交付提交已变化，请重新确认 CI。',409)
        const ready = rule.ciStatus === 'success'
        return { ready, reason:ready ? '当前提交 CI 已通过' : '等待当前提交 CI 通过' }
      }
    } else current(ticket.status,'backlog')
    if (rule.kind === 'children') {
      check(childRevision(p,ticket.id) === rule.childRevision, '子工单已移出，请重新确认等待范围。',409)
      const { total, done } = children.get(p,ticket.id)
      return { ready:total > 0 && total === done, reason:'子工单已验收 ' + done + ' / ' + total }
    }
    check(rule.kind === 'reply', '等待条件失效。',409)
    const name = member(p,rule.memberId)
    const since = rule.commentCursor ? position.get(p,rule.commentCursor)?.rowid : 0
    check(since !== undefined, '评论记录已变化，请重新设置等待。',409)
    const ready = !!replies.get(p,ticket.id,since,rule.memberId,rule.commentId)
    return { ready, reason:(ready ? '已收到 ' : '等待 ') + name + ' 的回复' }
  }

  return { configure, evaluate, source }
}
