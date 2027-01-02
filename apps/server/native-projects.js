import { isHarnessId, readyHarness } from '../../packages/harness-wire.js'
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { pluginFields } from '../../packages/agent-plugins/catalog.js'
import { check, current, distinct, field, id, list, requireRole } from './data.js'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
const projectScope = p => uuid(p) && p !== WORKSPACE_ID && p !== WORKSPACE_SCOPE
const supported = harness => harness?.status === 'ready' && ['optional','required'].includes(harness?.capabilities?.nativeProject)

// The real provider identifier stays on the Client. Partition its advertised
// handles before writing any part of the inventory to a project projection.
export function nativeInventory(device, input = []) {
  const entries = list(input,'原生项目').map(row => {
    check(row && Object.keys(row).every(k => ['projectId','harnessId','key','name'].includes(k)) &&
      projectScope(row.projectId) && uuid(row.key) && isHarnessId(row.harnessId), '原生项目授权无效。')
    const name = field(row.name,'原生项目名称',100)
    check(name === row.name && !/\p{Cc}/u.test(name),'原生项目名称无效。')
    return row
  })
  return distinct(entries,'原生项目授权',row => row.key)
    .filter(row => supported(readyHarness(device,row.harnessId)))
}

export function nativeStatus(device, harness) {
  const plugin = harness?.id
  const key = device?.nativeBindings?.[plugin]
  const bound = !!key && supported(harness) &&
    device.nativeProjects?.some(row => row.harnessId === plugin && row.key === key)
  const unavailable = key ? !bound : harness?.capabilities?.nativeProject === 'required'
  const native = device?.nativeVersions?.[plugin]
  // Any policy change ends the lease even if the same plugin is enabled again.
  const version = harness?.pluginRevision ? harness.pluginRevision + '/' + (native ?? '') : native
  return { key, bound, unavailable, version }
}

export function configureNative(store, { projectId:p, permissions }, input) {
  requireRole(permissions,'manage')
  const { deviceId, harnessId, key, previousKey } = input
  check(projectScope(p) && uuid(deviceId) && isHarnessId(harnessId) &&
    (key === null || uuid(key)) && Object.keys(input).every(k =>
      ['deviceId','harnessId','key','previousKey','operationId'].includes(k)), '原生项目绑定无效。')
  const device = store.get(p,'device',deviceId)
  check(!device.revoked,'设备授权已撤销。',409)
  const previous = device.nativeBindings?.[harnessId] ?? null
  current(previous,previousKey)
  if (key) {
    check(supported(readyHarness(device,harnessId)) &&
      device.nativeProjects?.some(row => row.harnessId === harnessId && row.key === key),
      '此设备和插件未向当前项目开放该原生项目。',409)
  }
  if (previous !== key) {
    const bindings = { ...device.nativeBindings }
    if (key) bindings[harnessId] = key
    else delete bindings[harnessId]
    // Clearing and re-adding the same grant must not revive a previous session.
    store.put(p,'device',{ ...device, nativeBindings:bindings,
      nativeVersions:{ ...device.nativeVersions, [harnessId]:id() } })
  }
  return {deviceId,harnessId,key}
}

export function pluginDevice(device, manage = false) {
  const { nativeProjects, nativeBindings, nativeVersions, ...view } = device
  if (manage && !device.revoked) {
    if (nativeProjects?.length) view.nativeProjects = nativeProjects
    if (nativeBindings) view.nativeBindings = nativeBindings
  }
  if (device.harnesses) view.harnesses = device.harnesses.map(h => {
    const { bound, unavailable } = nativeStatus(device,h)
    return { ...h, ...(h.capabilities && { fields:pluginFields(h.capabilities) }),
      ...(bound && { nativeBound:true }), ...(unavailable && { nativeUnavailable:true }) }
  })
  return view
}
