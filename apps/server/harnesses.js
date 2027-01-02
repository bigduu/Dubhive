import { nativeStatus } from './native-projects.js'
import { check, current, distinct, field, list } from './data.js'
import { MAX_HARNESSES, isHarnessId, isHarnessEntry, publicHarness, readyHarness } from '../../packages/harness-wire.js'

export function mcpTools(values) {
  const names = list(values, '工具', 128).map(value => field(value, '工具名称', 160))
  check(names.length > 0, 'MCP 需要声明已授权工具。')
  return distinct(names, '工具').sort()
}

// Commands and launch arguments belong to the local profile, never the project.
export function inventory(data, device) {
  const { defaultHarnessId } = data
  if (defaultHarnessId === undefined && data.harnesses === undefined) return null
  check(isHarnessId(defaultHarnessId), '默认执行端无效。')
  const entries = list(data.harnesses, '执行端', MAX_HARNESSES).map(item => {
    check(isHarnessEntry(item), '执行端清单无效。')
    const name = field(item.name, '执行端名称')
    const version = item.version === undefined ? null : field(item.version, '执行端版本', 128)
    check(!/\p{Cc}/u.test(name) && !/\p{Cc}/u.test(version ?? ''), '执行端名称或版本无效。')
    return publicHarness({ ...item, name, version })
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
  return readyHarness(device, id)
}

export function selectHarness(device, binding, { configuring = false } = {}) {
  const selected = available(device, binding.harnessId)
  check(selected, '此设备上的执行端不可用，请检查登录、安装和绑定。', 409)
  check(!binding.mcp?.length || selected.supportsMcp, '所选执行端不支持按会话附加 MCP。', 409)
  check(!selected.profileRequired || typeof binding.modelProfileId==='string' && binding.modelProfileId.trim(),
    '此执行端需要工作空间模型配置。',409)
  check(!binding.modelId || selected.capabilities?.model !== false, '所选插件不支持模型配置。',409)
  if (configuring) return selected
  const { unavailable, version } = nativeStatus(device, selected)
  check(!unavailable, '原生项目授权不可用，请项目管理员确认插件绑定。',409)
  return version ? { ...selected, bindingVersion:version } : selected
}

export function bindingChanged(device, job) {
  const plugin = available(device,job.harnessId)
  const entry = plugin ?? device.harnesses?.find(h => h.id === (job.harnessId ?? device.defaultHarnessId))
  if (entry?.pluginProblem) return true
  const status = nativeStatus(device,entry ?? {id:job.harnessId})
  return status.unavailable || job.bindingVersion !== status.version
}

export function harnessChanged(device, assignment) {
  const selected = available(device, assignment.harnessId)
  return !selected || bindingChanged(device,assignment) || selected.name !== assignment.harness ||
    (assignment.modelId && selected.capabilities?.model === false) || (assignment.mcp?.length > 0 && !selected.supportsMcp)
}
