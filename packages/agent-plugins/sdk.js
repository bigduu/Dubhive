// A manifest identifies an ACP plugin. Only a Client can choose its launcher.
const keys = ['apiVersion', 'id', 'name', 'version', 'description']

export function isExternalPlugin(id) {
  return typeof id === 'string' && id.length <= 48 && /^x-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)
}

export function isPluginVersion(value) {
  return typeof value === 'string' && value.length <= 48 &&
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value)
}

function label(value, key, limit) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) || [...value.trim()].length > limit)
    throw new TypeError(`插件 ${key} 需要 1–${limit} 个字符的单行文本。`)
  return value.trim()
}

export function definePlugin(input) {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Object.keys(input).some(key => !keys.includes(key)))
    throw new TypeError('请提供仅含公开字段的插件清单。')
  const { apiVersion, id, name, version, description } = input
  if (apiVersion !== 1) throw new TypeError('插件 apiVersion 必须为 1。')
  if (!isExternalPlugin(id)) throw new TypeError('插件 ID 需要以 x- 开头，使用小写字母、数字和短横线，最多 48 个字符。')
  if (!isPluginVersion(version)) throw new TypeError('插件版本请使用三段数字，例如 1.0.0。')
  return Object.freeze({ apiVersion, id, name:label(name, 'name', 100), version,
    ...(Object.hasOwn(input, 'description') && { description:label(description, 'description', 400) }) })
}

if (import.meta.main) {
  const [, , action, file, ...extra] = process.argv
  if (action !== 'check' || !file || extra.length) {
    console.error('bun packages/agent-plugins/sdk.js check FILE')
    process.exitCode = 1
  } else {
    Bun.file(file).json().then(definePlugin).then(plugin => {
      console.log(JSON.stringify(plugin, null, 2))
    }).catch(error => {
      console.error(error instanceof TypeError ? error.message : '无法读取插件清单，请检查文件路径和 JSON 格式。')
      process.exitCode = 1
    })
  }
}
