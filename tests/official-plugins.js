export async function enableOfficial(owner,...ids) {
  for (const id of ids) {
    const post = data => owner.request('plugins',{operationId:crypto.randomUUID(),...data})
    const {plugins} = await post({action:'installOfficial',id,version:'1.0.0'})
    const {config,revision} = plugins.find(p=>p.id===id)
    await post({action:'update',id,revision,config,enabled:true})
  }
}
