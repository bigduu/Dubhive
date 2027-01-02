import { agentRecipes, recipeFor } from '../../packages/agent-plugins/recipes.js'
import { webProviders, loginLink, configurableProviders, sealedConfiguration } from '../../packages/agent-plugins/login.js'
import { advertisedModels } from '../../packages/harness-wire.js'
import { WORKSPACE_ID } from '../../packages/resource-wire.js'
import { check, current, id } from './data.js'
import { modelProfiles } from './storage/model-profiles.js'
import { workspaceModels, clientBindings, publicKey } from './model-profiles.js'
import { setupStore } from './storage/plugin-setup.js'
import { runtimeOnline } from './storage/runtime.js'

const errors = {
  configuration_failed:'配置未生效，请重新打开接入页，核对端点、模型与密钥后重试。',
  no_models:'登录成功，但当前账号没有可用模型。请核对厂商的模型权限或额度，然后重新检测。',
  unavailable:'请检查本机程序与 ACP 初始化。',
  login_required:'请在 Client 上完成模型登录或检查本地模型服务。',
  unsupported:'此 Client 尚不支持该插件，请升级或在本机配置。',
  install_failed:'下载、校验或安装失败，请检查网络和可用空间。',
  conflict:'已有配置与插件冲突，未替换本机程序。',
  missing_dependency:'请检查 Client 的依赖与本机模型服务。',
  offline:'接入中断，请重新检测。',
}
const active = task => task?.expires > Date.now() && ['pending','running'].includes(task.status)
const same = (task,plugin) => plugin?.enabled && task?.pluginId === plugin.id &&
  task.revision === plugin.revision && task.recipeId === recipeFor(plugin)?.id

const providers = agentRecipes.filter(r=>r.builtin).map(r=>r.pluginId)
function capabilities(input) {
  if (!Array.isArray(input?.supported) || !Array.isArray(input?.installed)) return
  const supported = providers.filter(id=>input.supported.includes(id))
  const installed = supported.filter(id=>input.installed.includes(id))
  const models = {}
  for (const id of installed) {
    models[id] = advertisedModels(input.models?.[id])
  }
  const web = installed.filter(id=>webProviders.includes(id) && Array.isArray(input.web) && input.web.includes(id))
  const setupKey = publicKey(input.setupKey)
  const modelKey = publicKey(input.modelKey)
  const bindings = clientBindings(input.bindings,installed)
  const magpiePort = Number.isInteger(input.magpiePort) && input.magpiePort>0 && input.magpiePort<=65535
    ? input.magpiePort : undefined
  return {supported,installed,models,web,setupKey,magpiePort,modelKey,bindings}
}

function clientView({device,seen,managed,task,programs},plugin) {
  const item = device.harnesses?.find(h => h.id === plugin.id)
  const view = {id:device.id,name:device.name,online:runtimeOnline(seen),managed:!!managed,
    status:item?.status ?? 'unknown',version:item?.version}
  if (plugin.builtin) {
    view.installable = !!programs?.supported.includes(plugin.id)
    view.canLogin = !!programs?.installed.includes(plugin.id)
    if (programs?.web?.includes(plugin.id)) view.webLogin = true
    view.model = plugin.config.allowModel && item?.capabilities?.model !== false
    if (managed && view.canLogin && plugin.config.allowModel && configurableProviders.includes(plugin.id) && programs.setupKey) {
      view.setupKey = programs.setupKey
      view.profileRequired = item?.profileRequired
      view.magpiePort = programs.magpiePort
    }
    if (view.model && item?.status === 'ready') view.models = programs?.models?.[plugin.id]
  }
  if (same(task,plugin)) {
    const {id,action,code,expires} = task
    let {status} = task
    // A receipt never grants a usable harness. Wait for the policy-filtered inventory.
    if (['login','configure','bindModel'].includes(action) && status === 'ready' && !task.synced) status = 'running'
    if (status === 'ready' && item?.status !== 'ready') status = task.synced ? 'failed' : 'running'
    if (action === 'install' && code === 'login_required' && view.installable && !view.canLogin) status = 'running'
    if (status !== 'ready' && expires <= Date.now()) status = 'expired'
    if (status === 'missing' && !item) view.status = 'missing'
    const reason = task.synced && status === 'failed' && view.status === 'login_required' ? 'login_required' : code
    if (status === 'failed' && view.canLogin && ['login_required','no_models'].includes(reason)) status = reason
    if (status === 'failed' && view.status === 'no_models') status = 'no_models'
    view.task = {id,action,status,code:reason,message:errors[reason]}
  }
  return view
}

export function pluginSetup(db,plugins) {
  const store = setupStore(db)
  const profiles = modelProfiles(db)
  const models = workspaceModels(store,profiles,plugins)
  // Only reusable device-bound profiles persist encrypted envelopes.
  const temporary = new Map()
  function forget(id) {
    clearTimeout(temporary.get(id)?.timer)
    temporary.delete(id)
  }
  function remember(task,data) {
    const timer = setTimeout(()=>forget(task.id),Math.max(0,task.expires-Date.now())).unref()
    temporary.set(task.id,{...data,timer})
  }
  function lookup(user,pluginId) {
    const plugin = plugins.list(user).plugins.find(p => p.id === pluginId)
    check(plugin,'插件未安装。',404)
    check(plugin.enabled,'插件已停用。',409)
    return plugin
  }
  function list(user,pluginId) {
    const plugin = lookup(user,pluginId)
    const clients = store.owned(user.id).map(row => {
      const view = clientView(row,plugin)
      if (view.setupKey) view.profiles = profiles.available(user.id,view.id,pluginId)
      if (view.webLogin && view.online && view.task?.action === 'login' && authorized(row,row.task)) {
        const link = temporary.get(row.task.id)?.url
        view.task.link = link
        if (pluginId==='kimi' && link) view.task.userCode = new URL(link).searchParams.get('user_code')
      }
      return view
    })
    const recipe = recipeFor(plugin)
    const result = {userId:user.id,pluginId,revision:plugin.revision,clients}
    if (recipe) {
      const {id,version,note} = recipe
      result.recipe = {id,package:recipe.package,version,note}
    }
    return result
  }

  function request(user,input) {
    const {userId,pluginId,revision,deviceId,action,operationId} = input
    const plugin = lookup(user,pluginId)
    check(user.id === userId,'请重新确认当前账号。',403)
    check(Object.keys(input).every(k => ['userId','pluginId','revision','deviceId','action','operationId'].includes(k) ||
        action==='cancel' && k==='taskId' || action==='configure' && k==='sealed' || action==='bindModel' && k==='modelProfileId')
      && typeof deviceId === 'string' && typeof operationId === 'string' && operationId.length > 0 && operationId.length <= 80
      && ['detect','install','login','cancel','configure','bindModel'].includes(action),'接入请求无效。')
    current(plugin.revision,revision)
    const row = store.target(deviceId)
    check(row?.owner === user.id && row.managed,'仅能管理本人已授权的工作空间 Client。',403)
    const client = clientView(row,plugin)
    const prior = row.task
    if (action === 'cancel') {
      check(['login','configure','bindModel'].includes(prior?.action) && prior.id===input.taskId && same(prior,plugin),'授权任务已变化。',409)
      if (active(prior)) {
        forget(prior.id)
        store.save(deviceId,{...prior,status:'cancelled'})
      }
      return list(user,pluginId)
    }
    if (prior?.operationId === operationId) {
      check(client.task?.action === action,'操作已变化。',409)
      return list(user,pluginId)
    }
    check(client.online,'Client 已离线。',409)
    check(!authorized(row,prior),'Client 正在处理另一项接入请求。',409)
    const recipeId = recipeFor(plugin)?.id
    if (action==='bindModel') {
      check(recipeId && client.setupKey && typeof input.modelProfileId==='string' &&
        profiles.envelope(row,input.modelProfileId,pluginId),'该配置未授权给此设备或与执行端不兼容。',403)
    }
    if (action === 'configure') {
      check(recipeId && client.setupKey,'仅已授权且支持模型配置的官方执行端可用。',403)
      check(sealedConfiguration(input.sealed),'请通过设备加密表单提交配置。')
    }
    if (action === 'login') {
      check(recipeId && client.webLogin && (client.status === 'login_required' ||
        client.status === 'ready' && client.setupKey),'请先检测支持登录的官方执行端。',409)
    }
    if (action === 'install') {
      check(recipeId && client.task?.action === 'detect' && client.task.status === 'missing' &&
        client.installable !== false && (['missing','missing_adapter'].includes(client.status) ||
          pluginId === 'bamboo' && client.status === 'unavailable'),'请先检测缺失的 Agent 并确认安装。',409)
    }
    const task = {id:id(),userId,pluginId,revision,action,operationId,recipeId,
      status:'pending',expires:Date.now()+(action === 'login' || action === 'install' ? 360000 : 180000)}
    if (action==='bindModel') task.modelProfileId=input.modelProfileId
    store.save(deviceId,task)
    if (action==='configure') remember(task,{key:client.setupKey,sealed:input.sealed})
    return list(user,pluginId)
  }

  function authorized(row,task) {
    if (!row?.managed || !active(task) || task.userId !== row.owner) return false
    if (task.action === 'login' && !row.programs?.web?.includes(task.pluginId)) return false
    if (task.action === 'install' && providers.includes(task.pluginId) && !row.programs?.supported.includes(task.pluginId)) return false
    const plugin = plugins.find(task.pluginId)
    if (!same(task,plugin)) return false
    if (task.action==='bindModel') return plugin.config.allowModel && !!profiles.envelope(row,task.modelProfileId,task.pluginId)
    if (task.action==='configure') {
      const key = clientView(row,plugin).setupKey
      return !!key && key===temporary.get(task.id)?.key
    }
    return true
  }

  function poll(auth,body) {
    if (auth.project !== WORKSPACE_ID) return
    const device = auth.device.id
    const programs = capabilities(body.officialSetup)
    const task = store.consent(device,body.agentSetup === true && auth.device.sharedProjects === true,programs)
    if (task?.status === 'ready' && !task.synced &&
        (task.action!=='bindModel' || programs?.bindings.some(b=>b.id===task.modelProfileId && b.pluginId===task.pluginId)) &&
        auth.device.harnesses?.some(h => h.id === task.pluginId && h.status === 'ready'))
      store.save(device,{...task,synced:true})
    if (!active(task)) return models.hasRequest(device) ? models.pending(store.target(device)) : undefined
    const row = store.target(device)
    if (!authorized(row,task)) {
      forget(task.id)
      if (['configure','bindModel'].includes(task.action)) store.save(device,{...task,status:'failed',code:'configuration_failed'})
      return
    }
    const {id,pluginId,revision,action,recipeId} = task
    if (action==='bindModel') return {id,pluginId,revision,action,recipeId,
      operationId:task.operationId,...profiles.envelope(row,task.modelProfileId,pluginId)}
    if (action==='configure') return {id,pluginId,revision,action,recipeId,
      operationId:task.operationId,sealed:temporary.get(id).sealed}
    return {id,pluginId,revision,action,recipeId:!programs && providers.includes(pluginId) ? undefined : recipeId}
  }

  function report(auth,body) {
    if (auth.project===WORKSPACE_ID && body.catalog) return models.report(store.target(auth.device.id),body)
    const {id,status,code} = body
    check(Object.keys(body).every(k => ['id','status','code','link'].includes(k)) &&
      ['running','ready','missing','failed'].includes(status) &&
      (code === undefined || status === 'failed' && typeof code === 'string' && Object.hasOwn(errors,code)),
      '接入回执无效。')
    const row = store.target(auth.device.id)
    const task = row?.task
    check(auth.project === WORKSPACE_ID && task && task.id === id && authorized(row,task),
      '接入任务已失效。',409)
    check(task.status === 'running' || status === 'running','请先确认接入任务。',409)
    if (body.link !== undefined) {
      const url = loginLink(task.pluginId,body.link)
      check(task.action === 'login' && status === 'running' && url,'授权入口无效。')
      check(!temporary.has(id) || temporary.get(id).url===url,'授权入口已变化。',409)
      if (!temporary.has(id)) remember(task,{url})
    }
    if (status !== 'running') forget(id)
    if (task.status !== status) store.save(auth.device.id,{...task,status,code})
    return {ok:true}
  }
  return {list,request,poll,report,models,retired:device=>profiles.retired(store.target(device))}
}
