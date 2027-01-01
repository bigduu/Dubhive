import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, requireRole } from './data.js'

// All three queues share one project limit. Poll is advisory. Start checks
// again inside the same immediate transaction that claims the job.
export function executionPolicy(db,store) {
  const active = "kind IN ('assignment','routing','chat-turn') AND (json_extract(body,'$.status')='running' OR (kind='assignment' AND json_extract(body,'$.status')='unknown'))"
  db.exec("CREATE INDEX IF NOT EXISTS capacity_busy ON entities(project) WHERE "+active)
  const count = db.query("SELECT COUNT(*) total FROM entities WHERE project=? AND "+active)
  const lookup = db.query(`SELECT coalesce(json_extract(j.body,'$.design.modelId'),json_extract(b.body,'$.modelId'),json_extract(w.body,'$.modelId')) modelId, json_extract(j.body,'$.claimId') claimId
    FROM entities j LEFT JOIN entities b ON b.project=j.project AND b.kind='bot'
      AND b.id=json_extract(j.body,'$.botId') AND json_extract(j.body,'$.botRevision')=json_extract(b.body,'$.revision')
    LEFT JOIN workspace_resources w ON j.project='${WORKSPACE_SCOPE}' AND w.kind='bot'
      AND w.id=json_extract(j.body,'$.botId') AND json_extract(j.body,'$.botRevision')=json_extract(w.body,'$.revision')
    WHERE j.project=? AND j.kind IN ('assignment','routing','chat-turn') AND j.id=? AND json_extract(j.body,'$.deviceId')=?`)
  const capacity = p => store.all(p,'capacity')[0] ?? {max:null,revision:0}
  function configure(scope,{revision,max}) {
    requireRole(scope.permissions,'manage')
    current(capacity(scope.projectId).revision,revision)
    check(max===null || (Number.isSafeInteger(max) && max>0 && max<=1000),'并发数必须是 1 到 1000 的整数，或留空。')
    return store.put(scope.projectId,'capacity',{id:'project',revision:revision+1,max})
  }
  function full(p) {
    const {max} = capacity(p)
    return max!==null && count.get(p).total>=max
  }
  function client(run,op,auth,input,event) {
    const {project:p,device} = auth
    if (op==='start' && typeof input.id==='string') {
      const task=lookup.get(p,input.id,device.id)
      if (task) {
        check(task.claimId || !full(p),'项目并发已满，请等待其他任务完成。',409)
        check((input.modelId??null)===task.modelId,'请使用支持指定模型的新版 Client。',409)
      }
    }
    const result=run(op,auth,input,event)
    if (op!=='poll' || !result.job || result.job.revoked) return result
    if (!result.job.started && full(p)) return {job:null}
    const modelId=lookup.get(p,result.job.id,device.id)?.modelId
    if (modelId) {
      if (input.models!==true) return {job:null}
      result.job.modelId=modelId
    }
    return result
  }
  return {capacity,configure,client}
}
