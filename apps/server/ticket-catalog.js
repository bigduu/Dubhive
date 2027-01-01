import { WORKSPACE_SCOPE as workspace } from '../../packages/resource-wire.js'
import { check, current, distinct, field, id, list, requireRole } from './data.js'
import { enabledFields } from './ticket-fields.js'

const policy = (store,p) => store.all(p,'ticketCatalog')[0] ?? {id:'policy',revision:0,fields:[],labels:[]}
const statuses = (layout,p) => layout.snapshot(p).boardColumns.filter(c=>c.shared)

// Definitions have workspace identity. Enabling one grants no access to
// project ticket values, saved views or handoff rules.
export function ticketCatalog(store,layout,p) {
  const fields=store.all(workspace,'ticketField')
  const labels=store.all(workspace,'ticketLabel')
  const selected=policy(store,p)
  return {
    ticketCatalog:{fields,labels,statuses:statuses(layout,workspace),selected,
      revision:policy(store,workspace).revision,columnRevision:layout.snapshot(workspace).columnRevision},
    ticketLabels:labels.filter(l=>p===workspace || selected.labels.includes(l.id)).map(l=>l.name),
    ticketFields:enabledFields(store,p),
  }
}

export function configureCatalog(store,layout,scope,input) {
  const {projectId:p,user,permissions}=scope
  requireRole(permissions,'manage')
  return store.once(p,user.id,'ticket-catalog',input,()=>{
    const {boardColumns,columnRevision}=layout.snapshot(p)
    const previous=policy(store,p)
    current(previous.revision,input.revision)
    const next={...previous,revision:previous.revision+1}
    const columns = [...boardColumns]
    if (p===workspace) {
      const name=field(input.name,'名称',24).normalize('NFC')
      if (input.kind==='label') {
        const labels=store.all(workspace,'ticketLabel')
        check(labels.length<64 && !/[,，\r\n]/.test(name),'最多 64 个标准标签，名称不得含逗号或换行。')
        check(!labels.some(l=>l.name===name),'标签已存在。',409)
        store.put(p,'ticketLabel',{id:id(),name})
      } else {
        check(input.kind==='status','请选择标签或状态。')
        columns.splice(columns.findIndex(c=>c.id==='queued'),0,
          {id:'custom-'+id(),name,stage:'backlog',hidden:false,shared:true})
      }
    } else {
      function choose(key,definitions,max) {
        const ids=distinct(list(input[key],'目录选项',max),'目录选项')
        check(ids.every(key=>definitions.some(d=>d.id===key)),'工作空间目录已变化。',409)
        return ids
      }
      const attrs=store.all(workspace,'ticketField')
      next.fields=choose('fields',attrs,16)
      next.labels=choose('labels',store.all(workspace,'ticketLabel'),64)
      const fields=store.all(p,'ticketField').concat(attrs.filter(f=>next.fields.includes(f.id)))
      check(fields.length<=16,'每个项目最多启用 16 个属性。')
      distinct(fields,'属性名',f=>f.name)
      if (previous.fields.some(k=>!next.fields.includes(k))) {
        for (const ticket of store.all(p,'ticket'))
          check(previous.fields.every(k=>next.fields.includes(k) || !ticket.attributes?.[k]),'已有工单使用此属性，不能停用。',409)
      }
      const shared=statuses(layout,workspace)
      const enabled=choose('statuses',shared,24)
      for (const column of boardColumns.filter(c=>c.shared && !enabled.includes(c.id)))
        columns.splice(columns.indexOf(column),1)
      for (const column of shared.filter(c=>enabled.includes(c.id) && !columns.some(item=>item.id===c.id)))
        columns.splice(columns.findIndex(c=>c.id==='queued'),0,{...column,initial:false})
    }
    if (input.kind!=='label' || p!==workspace) {
      current(columnRevision,input.columnRevision)
      layout.save(scope,{operationId:id(),revision:columnRevision,columns,initial:input.initial},true)
    }
    return store.put(p,'ticketCatalog',next)
  })
}
