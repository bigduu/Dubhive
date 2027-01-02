import { repositoryStore } from './storage/git-pool.js'
import { hasPendingWork, runningForDevice } from './storage/execution.js'
import { check, current, distinct, id, list, now } from './data.js'
import { registration } from './git.js'

const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

// A Client advertises a local allowlist, not a project mapping. Keep it out of
// runtime snapshots: a runtime can be visible where its repositories are not.
function manifest(input) {
  const items=list(input,'本机仓库',64).map(row=>{
    check(row && Object.keys(row).every(k=>['projectId','key','git'].includes(k)) &&
      uuid(row.projectId) && uuid(row.key) && row.git,'仓库授权字段无效。')
    return {projectId:row.projectId,key:row.key,...registration(row.git)}
  })
  distinct(items,'仓库授权',r=>r.key)
  return distinct(items,'项目仓库',r=>r.projectId+'/'+r.git.repository)
}

export function gitPool(db,store) {
  const repositories=repositoryStore(db)
  const {options}=repositories

  // Changes to local approval fail closed. Even a brief disappearance fences
  // the current mapping. Restoring the path requires a fresh project choice.
  function refresh(home,input) {
    const items=input===undefined ? [] : manifest(input)
    if (!repositories.replace(home,items)) return []
    const projects=new Set()
    for (const {project,device:d} of repositories.byDevice(home)) {
      projects.add(project)
      if (!d.repositoryKey || d.repositoryUnavailable || items.some(item=>item.projectId===project &&
        item.key===d.repositoryKey && JSON.stringify(d.git)===JSON.stringify(item.git))) continue
      store.put(project,'device',{...d,repositoryUnavailable:true})
      for (const a of runningForDevice(db,project,d.id)) {
        if (!a.stopRequest) store.put(project,'assignment',{...a,handoffStopped:true,
          stopRequest:{at:now(),by:'Client',reason:'本机仓库授权已变化。'}})
      }
    }
    return [...projects]
  }

  function configure(project,alias,previous,devices,keys={}) {
    const selected=new Set(devices.map(d=>d.id))
    check(keys && typeof keys==='object' && !Array.isArray(keys) &&
      Object.keys(keys).every(key=>selected.has(key) && uuid(keys[key])),'请重新确认本机仓库授权。')
    const available=options(project)
    function idle(d) {
      check(!hasPendingWork(db,project,d.id),'请先结束或取消该运行时上的任务，再更改仓库。',409)
    }
    for (const key of previous?.deviceIds ?? []) {
      if (selected.has(key)) continue
      const d=store.get(project,'device',key)
      if (d.repositoryKey && d.git?.repository===alias && !d.revoked) {
        idle(d)
        const {repositoryKey,checkoutId,git,repositoryUnavailable,...rest}=d
        store.put(project,'device',rest)
      }
    }
    return devices.map(d=>{
      if (!d.shared) {
        check(!Object.hasOwn(keys,d.id),'直连设备不能变更本机仓库授权。',409)
        return d
      }
      check(!d.revoked && (!d.git || d.git.repository===alias),'请先从已绑定的仓库解除此运行时。',409)
      const option=available.find(o=>o.deviceId===d.id && o.git.repository===alias)
      check(option,'此项目或运行时没有对应的本机仓库授权。',409)
      current(option.key,keys[d.id])
      if (d.repositoryKey===option.key && !d.repositoryUnavailable) return d
      idle(d)
      return store.put(project,'device',{...d,git:option.git,repositoryKey:option.key,
        checkoutId:id(),repositoryUnavailable:false})
    })
  }

  function publishers(home) {
    return repositories.byDevice(home).flatMap(({project,device})=>{
      return device.repositoryKey && !device.repositoryUnavailable && !device.revoked && device.git?.publish
        ? [{project,device}] : []
    })
  }
  return {options,refresh,configure,publishers}
}
