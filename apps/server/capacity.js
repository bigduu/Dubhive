import { modelProfiles } from './storage/model-profiles.js'
import { executionQueue } from './storage/execution.js'
import { check, current, requireRole } from './data.js'

// All three queues share one project limit. Poll is advisory. Start checks
// again inside the same immediate transaction that claims the job.
export function executionPolicy(db,store) {
  const queue = executionQueue(db)
  const capacity = p => store.all(p,'capacity')[0] ?? {max:null,revision:0}
  function configure(scope,{revision,max}) {
    requireRole(scope.permissions,'manage')
    current(capacity(scope.projectId).revision,revision)
    check(max===null || (Number.isSafeInteger(max) && max>0 && max<=1000),'并发数必须是 1 到 1000 的整数，或留空。')
    return store.put(scope.projectId,'capacity',{id:'project',revision:revision+1,max})
  }
  function full(p) {
    const {max} = capacity(p)
    return max!==null && queue.active(p)>=max
  }
  const limit = run => (op,auth,input,event) => {
    const {project:p,device,physicalId} = auth
    const allowed = task=>!task?.modelProfileId || modelProfiles(db)
      .available(task.ownerId,physicalId,task.harnessId).some(m=>m.id===task.modelProfileId)
    if (op==='start' && typeof input.id==='string') {
      const task=queue.task(p,input.id,device.id)
      if (task) {
        check(task.claimId || !full(p),'项目并发已满，请等待其他任务完成。',409)
        check((input.modelProfileId??null)===task.modelProfileId && allowed(task),'工作空间模型授权已变化，请重新绑定。',409)
        check((input.modelId??null)===task.modelId,'请使用支持指定模型的新版 Client。',409)
      }
    }
    const result=run(op,auth,input,event)
    if (op!=='poll' || !result.job || result.job.revoked) return result
    if (!result.job.started && full(p)) return {job:null}
    const task=queue.task(p,result.job.id,device.id)
    if (task?.modelProfileId) {
      if (!allowed(task)) return result.job.started ? {job:{...result.job,revoked:true,stopRequested:true,prompt:'',skills:[],mcp:[]}} : {job:null}
      result.job.modelProfileId=task.modelProfileId
    }
    const modelId=task?.modelId
    if (modelId) {
      if (input.models!==true) return {job:null}
      result.job.modelId=modelId
    }
    return result
  }
  return {capacity,configure,limit}
}
