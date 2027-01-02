import { eligibleMember, useReceipts } from './storage/workspace-use.js'
import { check, current, id } from './data.js'
import { runtimeOnline } from './storage/runtime.js'

// A use receipt belongs to one member. New consent creates a new receipt so
// withdrawing and granting again can never resume an old session.
export function workspaceUse(db,resources) {
  const uses=useReceipts(db)
  function change(action,resource,{member,revision,grantId}) {
    check(['runtime','mcp','localSkill','skill'].includes(resource.kind),'此资源不支持单独授权。')
    check(typeof member==='string' && resource.owner!==member && eligibleMember(db,member),'请选择有效的工作空间成员。')
    const machine=resource.kind==='runtime' ? resource : resources.read(resource.body.deviceId)
    if (action==='unuse') {
      check(typeof grantId==='string' && uses.revoke(resource,member,grantId),'授权已变化，请刷新。',409)
      return {ok:true}
    }
    current(resource.body.revision??1,revision)
    if (resource.kind!=='skill') {
      check(machine?.owner===resource.owner && machine.body.sharedProjects && !machine.body.revoked,
        '需要支持隔离执行的运行时。',409)
      check(resource.kind==='runtime' || uses.consent(machine.id,member),'请先给该成员授权此运行时。',409)
    }
    check(!uses.consent(resource.id,member),'已授权此成员，请先撤销旧授权。',409)
    const key=id()
    uses.issue(key,resource.id,member,revision)
    return {id:key}
  }
  // Return only the selected version or approved capability descriptors.
  // Never publish paths, repository data, pairing details, or other tools.
  function forMember(member) {
    const rows=uses.borrowed(member)
    const entries=new Map()
    for (const row of rows) {
      const raw=row.body
      let body
      if (row.kind==='runtime') {
        if (raw.revoked || !raw.sharedProjects) continue
        const {id,name,harness,harnesses,defaultHarnessId,supportsMcp}=raw
        body={id,name,harness,harnesses,defaultHarnessId,supportsMcp,sharedProjects:true,
          skills:[],mcp:[],workspace:'已获使用权',online:runtimeOnline(row.seen)}
      } else if (row.kind==='skill') {
        const version=raw.versions.find(v=>v.revision===row.revision)
        if (!version) continue
        const {name,description,revision,text,files=[]}=version
        const length=[...text].length+files.reduce((n,f)=>n+[...f.path].length+[...f.text].length,0)
        body={id:raw.id,name,description,revision,versions:[{name,description,revision,length}]}
      } else {
        const runtime=entries.get(raw.deviceId)
        if (!runtime) continue
        runtime.body[row.kind==='mcp'?'mcp':'skills'].push(raw)
        body=raw
      }
      entries.set(row.id,{...row,body})
    }
    return entries
  }
  function bind(member,data) {
    const receipts=[]
    const requireUse=(resource,kind,revision)=>{
      check(resource?.kind===kind && !resource.body.revoked,'找不到工作空间资源。',404)
      if (resource.owner!==member) {
        const grant=uses.consent(resource.id,member)
        check(grant && (revision===undefined || revision===grant.revision),'找不到工作空间资源。',404)
        receipts.push(grant.id)
      }
      return resource.body
    }
    const device=data.deviceId==null ? null : requireUse(resources.read(data.deviceId),'runtime')
    if (receipts.length) {
      check(device.sharedProjects,'共享运行时须支持隔离执行。',409)
      for (const [key,kind] of [['skills','localSkill'],['mcp','mcp']]) {
        if (!Array.isArray(data[key])) continue
        for (const item of data[key]) {
          const ref=typeof item?.id==='string' && uses.capability(kind,device.id,item.id)
          requireUse(resources.read(ref),kind)
        }
      }
    }
    return {device,receipts,skill:pin=>requireUse(resources.read(pin.id),'skill',pin.revision)}
  }
  return {change,invalidate:uses.invalidate,forMember,bind,recipients:uses.recipients,
    active:(bot,member)=>!bot.useReceipts || bot.useReceipts.every(key=>uses.valid(key,member))}
}
