import { agentPlugins } from '../../packages/agent-plugins/catalog.js'
import { definePlugin } from '../../packages/agent-plugins/sdk.js'
import { officialExtension, officialExtensions } from '../../packages/agent-plugins/official.js'
import { npmDirectory } from './npm-plugins.js'
import { check, current } from './data.js'
import { pluginStorage } from './storage/plugins.js'

const defaults = {allowMcp:true,allowModel:true,allowNativeProjects:true}
const builtins = agentPlugins.map(p => ({preinstalled:false,...p,version:'1.0.0',builtin:true}))
const included = builtins.filter(p => p.preinstalled).map(p => ({...p,enabled:true,revision:1,config:defaults}))
const optional = builtins.filter(p => !p.preinstalled)
const keys = (data, names) => data && Object.keys(data).every(k => names.includes(k))
function admin(user) {
  check(user,'请先登录。',401)
  check(user.admin && !user.guest,'仅工作空间管理员可管理插件。',403)
}

function official(plugin) {
  if (plugin.npm) return false
  if (!plugin.builtin) return !!officialExtension(plugin)
  return builtins.some(p => p.id === plugin.id && p.name === plugin.name && p.version === plugin.version)
}

function view(catalog) {
  return {
    plugins:[...catalog.values()].map(p => ({...p,official:official(p)})),
    officialPlugins:[...optional,...officialExtensions].map(p => ({...p,official:true})),
  }
}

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
  if (plugin?.preinstalled && plugin.revision === 1) return entry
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

function update(input, catalog, release) {
  if (input.action === 'installOfficial') {
    check(keys(input,['action','id','version','operationId']),'官方插件只能从内置目录选择。')
    const selected = optional.find(p => p.id === input.id)
    check(selected,'此插件不在可安装的官方目录中。',404)
    current(selected.version,input.version)
    check(!catalog.has(selected.id),'插件已安装。',409)
    return {...selected,enabled:false,revision:1,config:defaults}
  }
  if (input.action === 'install' || input.action === 'installNpm') {
    let manifest
    if (input.action === 'installNpm') {
      check(release,'请先核对 npm 插件。')
      manifest = release.manifest
    } else {
      check(keys(input,['action','operationId','manifest']),'请仅提交插件清单。')
      try { manifest = definePlugin(input.manifest) }
      catch (error) { check(false,error.message) }
    }
    check(!catalog.has(manifest.id),'插件已安装。',409)
    check([...catalog.values()].filter(p => !p.builtin).length < 32,'工作空间最多安装 32 个第三方插件。')
    return {...manifest,...(release && {npm:release.npm}),builtin:false,enabled:false,revision:1,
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

export function workspacePlugins(db, npmFetch) {
  const directory = npmDirectory(npmFetch)
  const storage = pluginStorage(db)
  const catalog = () => new Map([...included,...storage.all()].map(p => [p.id,p]))
  function list(user) {
    admin(user)
    return view(catalog())
  }
  async function discover(user, params) {
    admin(user)
    return directory.list(params)
  }
  async function verify(user, input) {
    admin(user)
    check(keys(input,['action','operationId','manifest','npm']),'请仅提交 npm 来源与清单。')
    return directory.verify(input)
  }
  function inventory(deviceId, offer) {
    if (!offer) return null
    storage.record(deviceId,offer)
    return project(catalog(),offer)
  }
  function command(user, input, refresh, invalidate, release) {
    admin(user)
    const entries = catalog()
    const changed = update(input,entries,release)
    if (changed) {
      storage.put(changed)
      entries.set(changed.id,changed)
      for (const {device,offer} of storage.affected(changed.id)) {
        if (!device.revoked) refresh({...device,...project(entries,offer)})
      }
      invalidate()
    }
    return view(entries)
  }
  return {list,inventory,command,discover,verify,find:id => catalog().get(id)}
}
