import { advertisedModels } from '../../packages/harness-wire.js'
import { configurableProviders, sealedConfiguration } from '../../packages/agent-plugins/login.js'
import { check, distinct, field, id, list } from './data.js'
import { runtimeOnline } from './storage/runtime.js'

const uuid = s=>typeof s==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const only = (row,keys)=>row && Object.keys(row).every(k=>keys.includes(k))
export const publicKey = value=>typeof value==='string' && /^[A-Za-z0-9+/]{392}$/.test(value) ? value : undefined
export function clientBindings(input,installed) {
  if (!Array.isArray(input)) return []
  return input.slice(0,128).filter(v=>uuid(v?.id) && installed.includes(v.pluginId) && configurableProviders.includes(v.pluginId))
    .map(({id,pluginId})=>({id,pluginId}))
}

export function workspaceModels(store,models,plugins) {
  // Discovery is independent of plugin installation. Never persist the key,
  // decrypted endpoint, returned routes or a catalogue in a task/event.
  const requests = new Map()
  function view(user) {
    const enabled = plugins.list(user).plugins.filter(p=>p.enabled && p.builtin && p.config.allowModel && configurableProviders.includes(p.id))
    const clients = store.owned(user.id).filter(r=>r.managed && r.programs?.modelKey && r.programs.setupKey)
      .map(({device,programs,seen})=>({
        id:device.id,name:device.name,online:runtimeOnline(seen),modelKey:programs.modelKey,
        setupKey:programs.setupKey,magpiePort:programs.magpiePort,
        plugins:enabled.filter(p=>programs.installed.includes(p.id)).map(({id,name,revision,preinstalled})=>
          ({id,name,revision,preinstalled,ready:device.harnesses?.some(h=>h.id===id && h.status==='ready')})),
      }))
    return {userId:user.id,clients,profiles:models.list(user.id)}
  }
  function device(user,deviceId) {
    const row = uuid(deviceId) && store.target(deviceId)
    check(row?.owner===user.id && row.managed && row.programs?.setupKey,'只能选择本人托管的工作空间 Client。',403)
    check(runtimeOnline(row.seen),'Client 离线，请刷新。',409)
    return row
  }
  function request(user,input) {
    const {action,userId,id:key,deviceId,operationId} = input
    check(user?.admin && !user.guest && user.id===userId,'仅限工作空间管理员。',403)
    if (action==='catalog' || action==='lookup') {
      check(only(input,['action','userId','deviceId','operationId','sealed']) && uuid(operationId),'模型查询无效。')
      const {programs} = device(user,deviceId)
      const prior = requests.get(deviceId)
      if (action==='lookup') {
        check(prior && prior.userId===userId && prior.task.operationId===operationId && prior.key===programs.setupKey,'请刷新模型列表。',409)
        return prior.result ?? {status:'pending'}
      }
      check(sealedConfiguration(input.sealed),'请加密查询。')
      clearTimeout(prior?.timer)
      const task = {action,id:id(),operationId,sealed:input.sealed}
      const timer = setTimeout(()=>requests.delete(deviceId),20000).unref()
      requests.set(deviceId,{userId,key:programs.setupKey,task,timer})
      return {status:'pending'}
    }
    check(uuid(key),'配置 ID 无效。')
    if (action==='revoke') {
      check(only(input,['action','userId','id','deviceId']) && uuid(deviceId),'撤销请求无效。')
      models.remove(userId,key,deviceId)
    } else if (action==='delete') {
      check(only(input,['action','userId','id']),'删除请求无效。')
      models.remove(userId,key)
    } else {
      const {protocol,model,trustBridge} = input
      check(action==='create' && only(input,['action','userId','id','name','protocol','model','trustBridge','recipients']) &&
        advertisedModels([model]).length && ['openai','anthropic','gemini','magpie'].includes(protocol) &&
        typeof trustBridge==='boolean' && (!trustBridge || ['openai','magpie'].includes(protocol)),'模型配置无效。')
      const recipients = distinct(list(input.recipients,'授权设备',32),'授权设备',r=>r?.deviceId)
      check(recipients.length,'请选择授权设备。')
      for (const target of recipients) {
        check(only(target,['deviceId','modelKey','sealed']) && publicKey(target.modelKey) &&
          sealedConfiguration(target.sealed),'配置必须为每台设备单独加密。')
        check(device(user,target.deviceId).programs.modelKey===target.modelKey,'Client 身份已变化，请刷新。',409)
      }
      models.create(userId,{id:key,name:field(input.name,'配置名称',80),model,protocol,trustBridge},recipients)
    }
    return view(user)
  }
  function pending(row) {
    const entry = requests.get(row?.device.id)
    if (entry && !entry.result && entry.userId===row.owner && entry.key===row.programs?.setupKey) return entry.task
  }
  function report(row,body) {
    const task = pending(row)
    check(task && task.id===body.id,'模型查询已结束。',409)
    const values = advertisedModels(body.catalog?.models)
    const error = body.catalog?.error
    requests.get(row.device.id).result = values.length ? {status:'ready',models:values}
      : {status:'failed',error:['offline','auth','empty'].includes(error) ? error : 'unsupported'}
    delete task.sealed
    return {ok:true}
  }
  return {view,request,pending,report,hasRequest:deviceId=>requests.has(deviceId)}
}
