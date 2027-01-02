import { agentPlugins } from '../../packages/agent-plugins/catalog.js'
import { definePlugin } from '../../packages/agent-plugins/sdk.js'
import { check, current } from './data.js'
import { pluginStorage } from './storage/plugins.js'

const defaults = {allowMcp:true,allowModel:true,allowNativeProjects:true}
const builtins = agentPlugins.map(p => ({...p,version:'1.0.0',builtin:true,enabled:true,revision:1,config:defaults}))
const keys = (data, names) => data && Object.keys(data).every(k => names.includes(k))
const admin = user => check(user.admin && !user.guest,'仅工作空间管理员可管理插件。',403)

function blocked(plugin, entry) {
  if (!plugin) return '插件未安装'
  if (!plugin.enabled) return '插件已停用'
  if (!plugin.builtin && entry.pluginVersion !== plugin.version) return '插件版本不匹配'
  if (!plugin.builtin && entry.name !== plugin.name) return '插件名称不匹配'
  if (!plugin.config.allowNativeProjects && entry.capabilities?.nativeProject === 'required')
    return '禁止原生项目绑定'
}

function applyPolicy(plugin, entry) {
  if (entry.id === 'custom') return entry
  const {allowMcp,allowModel,allowNativeProjects} = plugin?.config ?? {}
  const caps = entry.capabilities
  const problem = blocked(plugin,entry)
  if (plugin?.builtin && plugin.revision === 1) return entry
  return {...entry, pluginRevision:plugin?.revision ?? 0,
    ...(problem && {status:'unavailable',pluginProblem:problem}),
    supportsMcp:!!(allowMcp && entry.supportsMcp && !problem),
    capabilities:{resume:!!caps?.resume,model:!!allowModel && caps?.model !== false,
      nativeProject:allowNativeProjects ? caps?.nativeProject ?? 'none' : 'none',
      ...(allowNativeProjects && caps?.projectSource && {projectSource:caps.projectSource})}}
}

function project(catalog, offer) {
  const harnesses = offer.harnesses.map(h => applyPolicy(catalog.get(h.id),h))
  return { ...offer,harnesses,supportsMcp:harnesses.find(h => h.id === offer.defaultHarnessId).supportsMcp }
}

function update(input, catalog) {
  if (input.action === 'install') {
    check(keys(input,['action','operationId','manifest']),'请仅提交插件清单。')
    let manifest
    try { manifest = definePlugin(input.manifest) }
    catch { check(false,'无效的插件清单，请使用 SDK 校验格式。') }
    check(!catalog.has(manifest.id),'插件已安装。',409)
    check(catalog.size < builtins.length + 32,'工作空间最多安装 32 个第三方插件。')
    return {...manifest,builtin:false,enabled:false,revision:1,
      config:{...defaults,allowMcp:false,allowNativeProjects:false}}
  }
  const { id,revision,enabled,config } = input
  check(input.action === 'update' && keys(input,['action','id','revision','operationId','enabled','config']) &&
    typeof enabled === 'boolean' && keys(config,Object.keys(defaults)) &&
    Object.keys(defaults).every(k => typeof config[k] === 'boolean'),'请检查插件配置。')
  const plugin = catalog.get(id)
  check(plugin,'插件未安装。',404)
  current(plugin.revision,revision)
  if (enabled === plugin.enabled && Object.keys(defaults).every(k => config[k] === plugin.config[k])) return
  return { ...plugin, enabled, config, revision:revision+1 }
}

export function workspacePlugins(db) {
  const storage = pluginStorage(db)
  const catalog = () => new Map([...builtins,...storage.all()].map(p => [p.id,p]))
  function list(user) {
    admin(user)
    return {plugins:[...catalog().values()]}
  }
  function inventory(deviceId, offer) {
    if (!offer) return null
    storage.record(deviceId,offer)
    return project(catalog(),offer)
  }
  function command(user, input, refresh, invalidate) {
    admin(user)
    const entries = catalog()
    const changed = update(input,entries)
    if (changed) {
      storage.put(changed)
      entries.set(changed.id,changed)
      for (const {device,offer} of storage.affected(changed.id)) {
        if (!device.revoked) refresh({...device,...project(entries,offer)})
      }
      invalidate()
    }
    return {plugins:[...entries.values()]}
  }
  return {list,inventory,command}
}
