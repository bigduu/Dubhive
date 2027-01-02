// These cases exercise workflows using ready runtimes. A fresh Workspace
// has to opt into each official adapter before its Clients can offer it.
export async function enableOfficial(post,...ids) {
  for (const id of ids) {
    const result = await post("plugins",{action:"installOfficial",id,version:"1.0.0",operationId:crypto.randomUUID()})
    const {revision} = result.plugins.find(p=>p.id===id)
    await post("plugins",{action:"update",id,revision,enabled:true,operationId:crypto.randomUUID(),
      config:{allowMcp:true,allowModel:true,allowNativeProjects:true}})
  }
}
