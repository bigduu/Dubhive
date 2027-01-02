import { WORKSPACE_SCOPE } from '../../../packages/resource-wire.js'

export function executionQueue(db) {
  const active = "kind IN ('assignment','routing','chat-turn') AND (json_extract(body,'$.status')='running' OR (kind='assignment' AND json_extract(body,'$.status')='unknown'))"
  db.exec("CREATE INDEX IF NOT EXISTS capacity_busy ON entities(project) WHERE "+active)
  const count = db.query("SELECT COUNT(*) total FROM entities WHERE project=? AND "+active)
  const lookup = db.query(`SELECT coalesce(json_extract(j.body,'$.design.modelId'),json_extract(b.body,'$.modelId'),json_extract(w.body,'$.modelId')) modelId,
      coalesce(json_extract(j.body,'$.design.modelProfileId'),json_extract(b.body,'$.modelProfileId'),json_extract(w.body,'$.modelProfileId')) modelProfileId,
      coalesce(json_extract(b.body,'$.ownerId'),w.owner,json_extract(j.body,'$.actor')) ownerId,
      json_extract(j.body,'$.harnessId') harnessId, json_extract(j.body,'$.claimId') claimId
    FROM entities j LEFT JOIN entities b ON b.project=j.project AND b.kind='bot'
      AND b.id=json_extract(j.body,'$.botId') AND json_extract(j.body,'$.botRevision')=json_extract(b.body,'$.revision')
    LEFT JOIN workspace_resources w ON j.project='${WORKSPACE_SCOPE}' AND w.kind='bot'
      AND w.id=json_extract(j.body,'$.botId') AND json_extract(j.body,'$.botRevision')=json_extract(w.body,'$.revision')
    WHERE j.project=? AND j.kind IN ('assignment','routing','chat-turn') AND j.id=? AND json_extract(j.body,'$.deviceId')=?`)
  return {
    active:project=>count.get(project).total,
    task:(project,key,device)=>lookup.get(project,key,device),
  }
}

const running="SELECT body FROM entities WHERE project=? AND kind='assignment' AND json_extract(body,'$.status')='running'"
export function runningForBot(db,project,bot) {
  return db.query(running+" AND json_extract(body,'$.botId')=?").all(project,bot).map(row=>JSON.parse(row.body))
}

export function runningForDevice(db,project,device) {
  return db.query(running+" AND json_extract(body,'$.deviceId')=?").all(project,device).map(row=>JSON.parse(row.body))
}

export function hasPendingWork(db,project,device) {
  return !!db.query(`SELECT 1 FROM entities WHERE project=? AND kind IN ('assignment','routing','chat-turn')
    AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown') LIMIT 1`)
    .get(project,device)
}
