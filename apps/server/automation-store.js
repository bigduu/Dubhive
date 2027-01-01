import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, digest, id, now, secret } from './data.js'

// Public snapshots, command receipts and the event log never contain hook credentials.
// The hook receipt and every effect of the event commit in the same transaction.
export function automationStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_rules (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, fingerprint TEXT, body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS automation_project ON automation_rules(project,json_extract(body,'$.status'));
    CREATE INDEX IF NOT EXISTS ci_gate ON automation_rules(project,json_extract(body,'$.ticketId'),json_extract(body,'$.workflowRun'))
      WHERE json_extract(body,'$.ciMode')='repair';
    CREATE UNIQUE INDEX IF NOT EXISTS automation_wait ON automation_rules(project,json_extract(body,'$.ticketId'))
      WHERE json_extract(body,'$.status')='waiting';
    CREATE TABLE IF NOT EXISTS automation_events (
      rule TEXT NOT NULL REFERENCES automation_rules(id), event TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(rule,event)
    ) STRICT`)
  const gate = db.query(`SELECT json_extract(body,'$.status') status FROM automation_rules
    WHERE project=? AND json_extract(body,'$.ticketId')=? AND json_extract(body,'$.workflowRun')=?
    AND json_extract(body,'$.ciMode')='repair' ORDER BY rowid DESC LIMIT 1`)
  const select = db.query('SELECT body FROM automation_rules WHERE project=? AND id=?')
  const list = db.query('SELECT body FROM automation_rules WHERE project=? ORDER BY rowid DESC')
  const visible = db.query(`SELECT project,body FROM automation_rules
    WHERE project IN (SELECT projectId FROM access_ticket_roles WHERE userId=?)
    AND json_extract(body,'$.kind') IN ('schedule','webhook') ORDER BY rowid DESC`)
  const waiting = db.query("SELECT body FROM automation_rules WHERE project=? AND json_extract(body,'$.status')='waiting' ORDER BY rowid")
  const clock = db.query(`SELECT DISTINCT project FROM automation_rules WHERE json_extract(body,'$.status')='waiting'
    AND (json_extract(body,'$.nextAt')<=?1 OR json_extract(body,'$.deadline')<=?1)`)
  const projects = db.query("SELECT DISTINCT project FROM automation_rules WHERE json_extract(body,'$.status')='waiting'")
  const write = db.query(`INSERT INTO automation_rules(project,id,body) VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET body=excluded.body`)
  const key = db.query('UPDATE automation_rules SET fingerprint=? WHERE id=?')
  const hook = db.query('SELECT project,body FROM automation_rules WHERE id=? AND fingerprint=?')
  const receipt = db.query('SELECT fingerprint,result FROM automation_events WHERE rule=? AND event=?')
  const record = db.query('INSERT INTO automation_events VALUES(?,?,?,?)')
  const parse = row => JSON.parse(row.body)
  return {
    gated: (p,ticket,run) => !!run && ['waiting','attention'].includes(gate.get(p,ticket,run)?.status),
    get(p, key) {
      const row = select.get(p,key)
      check(row, '当前项目没有这条自动化。',404)
      return parse(row)
    },
    list: p => list.all(p).map(parse),
    visible: actor => visible.all(actor).map(row=>({...parse(row),projectId:row.project===WORKSPACE_SCOPE ? null : row.project})),
    waiting: p => waiting.all(p).map(parse),
    due: () => clock.all(now()).map(r => r.project),
    projects: () => projects.all().map(r => r.project),
    save(p, rule) {
      rule.updatedAt = now()
      rule.revision++
      write.run(p,rule.id,JSON.stringify(rule))
    },
    rotate(rule) {
      const token = secret()
      key.run(digest(token),rule.id)
      return token
    },
    revoke: rule => key.run(null,rule.id),
    lookup(ruleId, auth) {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth)?.[1]
      const row = token && hook.get(ruleId,digest(token))
      check(row, 'Webhook 未授权。',401)
      return { project:row.project, rule:parse(row) }
    },
    once(rule, input, handle) {
      const { eventId, sha, status } = input
      check(typeof eventId === 'string' && /^[a-zA-Z0-9._:/-]{1,160}$/.test(eventId), '请提供唯一事件编号。')
      const hash = digest(JSON.stringify(input.eventType ? [input.eventType] : input.runUrl ? [sha,status,input.runUrl] : [sha,status]))
      const previous = receipt.get(rule.id,eventId)
      if (previous) {
        check(previous.fingerprint === hash, '此前的事件编号已关联其他结果。',409)
        return { ...JSON.parse(previous.result), duplicate:true }
      }
      const result = handle()
      record.run(rule.id,eventId,hash,JSON.stringify(result))
      return result
    },
  }
}

export function appendRun(rule, status, reason, ticketId, eventId, runUrl) {
  const run = { id:id(), at:now(), status, reason, ticketId, eventId, ...(runUrl && {runUrl, ciStatus:rule.ciStatus}), ...(rule.sha && {sha:rule.sha}) }
  rule.runs = [run, ...rule.runs.slice(0,19)]
  rule.lastRunAt = run.at
  rule.reason = reason
  return run
}
