import { agentPlugins } from './agent-plugins/catalog.js'
import { isExternalPlugin, isPluginVersion } from './agent-plugins/sdk.js'

// "custom" is explicit only and must never be auto-discovered.
export const HARNESS_IDS = Object.freeze([...agentPlugins.map(plugin => plugin.id), 'custom'])
export const MAX_HARNESSES = HARNESS_IDS.length + 32
export const isHarnessId = id => HARNESS_IDS.includes(id) || isExternalPlugin(id)

// Display IDs only. Never send endpoints or full ACP option objects.
export function advertisedModels(values) {
  if (!Array.isArray(values)) return []
  return [...new Set(values.slice(0,64).filter(v => typeof v === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(v) && !v.includes('//')))]
}

const statuses = ['ready', 'login_required', 'no_models', 'missing_adapter', 'unavailable', 'missing']
const fields = ['id', 'name', 'status', 'version', 'supportsMcp', 'capabilities', 'pluginVersion', 'profileRequired']

function validCapabilities(value, id) {
  return typeof value?.resume === 'boolean' && typeof value.model === 'boolean' &&
    ['none','optional','required'].includes(value.nativeProject) &&
    (!Object.hasOwn(value, 'projectSource') ||
      (isExternalPlugin(id) && value.nativeProject === 'required' && value.projectSource === 'git'))
}

// Project explicit fields only. Never spread a local launcher, even on errors.
export function publicHarness({ id, name, status, supportsMcp, version, capabilities, pluginVersion, profileRequired }) {
  const row = { id, name, status, supportsMcp, ...(version && { version }) }
  if (profileRequired===true) row.profileRequired=true
  if (isExternalPlugin(id) && isPluginVersion(pluginVersion)) row.pluginVersion = pluginVersion
  if (validCapabilities(capabilities, id)) {
    const { resume, model, nativeProject, projectSource } = capabilities
    row.capabilities = { resume, model, nativeProject, ...(projectSource && { projectSource }) }
  }
  return row
}

// The receiver rejects additional fields instead of silently dropping them.
// Its field validators also enforce display name and version limits.
export function isHarnessEntry(item) {
  return isHarnessId(item?.id) && statuses.includes(item.status) &&
    (item.profileRequired===undefined || item.profileRequired===true) &&
    (isExternalPlugin(item.id) ? isPluginVersion(item.pluginVersion) : !Object.hasOwn(item, 'pluginVersion')) &&
    typeof item.supportsMcp === 'boolean' && Object.keys(item).every(key => fields.includes(key)) &&
    (item.capabilities === undefined || validCapabilities(item.capabilities,item.id) &&
      Object.keys(item.capabilities).length === (item.capabilities.projectSource ? 4 : 3))
}

export function readyHarness({ harnesses, defaultHarnessId }, id) {
  return harnesses?.find(item => item.id === (id ?? defaultHarnessId) && item.status === 'ready')
}
