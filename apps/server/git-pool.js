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
  db.exec(`CREATE TABLE IF NOT EXISTS client_repositories (
    device TEXT PRIMARY KEY, manifest TEXT NOT NULL CHECK(json_valid(manifest))
  ) STRICT`)
  // Older versions duplicated the legacy checkout on the workspace runtime.
  // The direct project projection already has the pinned registration.
  db.exec(`UPDATE workspace_resources SET body=json_set(json_remove(body,'$.git'),'$.legacyGit',json('true'))
    WHERE kind='runtime' AND json_type(body,'$.git')='object'`)
  const lookup=db.query('SELECT manifest FROM client_repositories WHERE device=?')
  const bindings=db.query(`SELECT g.device,g.target,g.binding,e.body
    FROM resource_grants g JOIN entities e ON e.project=g.target AND e.kind='device' AND e.id=g.binding
    WHERE g.revokedAt IS NULL AND g.kind IN ('runtime','bot') AND g.binding<>g.device
      AND (?1 IS NULL OR g.device=?1) AND (?2 IS NULL OR g.target=?2)`)
  const busy=db.query(`SELECT 1 FROM entities WHERE project=? AND kind IN ('assignment','routing','chat-turn')
    AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown') LIMIT 1`)
  const latest=(home)=>lookup.get(home)?.manifest ?? '[]'
  function options(project) {
    const rows=[]
    for(const g of bindings.all(null,project)) {
      const d=JSON.parse(g.body)
      if(d.revoked) continue
      for (const item of JSON.parse(latest(g.device))) {
        if(item.projectId===project) rows.push({deviceId:d.id,key:item.key,git:item.git})
      }
    }
    return rows
  }

  // Changes to local approval fail closed. Even a brief disappearance fences
  // the current mapping. Restoring the path requires a fresh project choice.
  function refresh(home,input) {
    const items=input===undefined ? [] : manifest(input)
    const encoded=JSON.stringify(items)
    if(encoded===latest(home)) return []
    db.query(`INSERT INTO client_repositories VALUES(?,?)
      ON CONFLICT(device) DO UPDATE SET manifest=excluded.manifest`).run(home,encoded)
    const projects=new Set()
    for (const g of bindings.all(home,null)) {
      projects.add(g.target)
      const d=JSON.parse(g.body)
      if (!d.repositoryKey || d.repositoryUnavailable || items.some(item=>item.projectId===g.target &&
        item.key===d.repositoryKey && JSON.stringify(d.git)===JSON.stringify(item.git))) continue
      store.put(g.target,'device',{...d,repositoryUnavailable:true})
      for(const row of db.query(`SELECT body FROM entities WHERE project=? AND kind='assignment'
          AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.status')='running'`).all(g.target,d.id)) {
        const a=JSON.parse(row.body)
        if (!a.stopRequest) store.put(g.target,'assignment',{...a,handoffStopped:true,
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
      check(!busy.get(project,d.id),'请先结束或取消该运行时上的任务，再更改仓库。',409)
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
    return bindings.all(home,null).flatMap(g=>{
      const device=JSON.parse(g.body)
      return device.repositoryKey && !device.repositoryUnavailable && !device.revoked && device.git?.publish
        ? [{project:g.target,device}] : []
    })
  }
  return {options,refresh,configure,publishers}
}
