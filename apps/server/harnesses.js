import { check, current, distinct, field, list } from './data.js'
import { HARNESS_IDS } from '../../packages/harness-wire.js'

const statuses = ['ready', 'login_required', 'missing_adapter', 'unavailable', 'missing']
const keys = ['id', 'name', 'status', 'version', 'supportsMcp']

// Commands and launch arguments belong to the local profile, never the project.
export function inventory(data, device) {
  const { defaultHarnessId } = data
  if (defaultHarnessId === undefined && data.harnesses === undefined) return null
  check(HARNESS_IDS.includes(defaultHarnessId), '默认执行端无效。')
  const entries = list(data.harnesses, '执行端', HARNESS_IDS.length).map(item => {
    check(HARNESS_IDS.includes(item?.id) && statuses.includes(item.status) && typeof item.supportsMcp === 'boolean' &&
      Object.keys(item).every(key => keys.includes(key)), '执行端清单无效。')
    const name = field(item.name, '执行端名称')
    const version = item.version === undefined ? null : field(item.version, '执行端版本', 128)
    check(!/\p{Cc}/u.test(name) && !/\p{Cc}/u.test(version ?? ''), '执行端名称或版本无效。')
    return { id: item.id, name, status: item.status, ...(version && { version }), supportsMcp: item.supportsMcp }
  })
  const harnesses = distinct(entries, '执行端', item => item.id)
  const primary = harnesses.find(item => item.id === defaultHarnessId)
  check(primary, '清单中缺少默认执行端。')
  // Existing single-harness profiles can upgrade in place only under the old name.
  if (device?.defaultHarnessId) current(defaultHarnessId, device.defaultHarnessId)
  check(primary.name === (device?.harness ?? data.harness), '默认执行端与原绑定不一致。', device ? 409 : 400)
  return { defaultHarnessId, harnesses, supportsMcp: primary.supportsMcp }
}

function available(device, id) {
  if (!device?.harnesses) {
    if (id == null) return { name: device?.harness, supportsMcp: device?.supportsMcp }
    return null
  }
  return device.harnesses.find(item => item.id === (id ?? device.defaultHarnessId) && item.status === 'ready')
}

export function selectHarness(device, binding) {
  const selected = available(device, binding.harnessId)
  check(selected, '此设备上的执行端不可用，请检查登录、安装和绑定。', 409)
  check(!binding.mcp?.length || selected.supportsMcp, '所选执行端不支持按会话附加 MCP。', 409)
  return selected
}

export function harnessChanged(device, assignment) {
  const selected = available(device, assignment.harnessId)
  return !selected || selected.name !== assignment.harness || (assignment.mcp?.length > 0 && !selected.supportsMcp)
}
