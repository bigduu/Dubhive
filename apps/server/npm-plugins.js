import { isDeepStrictEqual } from 'node:util'
import { defineNpmPlugin, isPackageName, pluginKeyword } from '../../packages/agent-plugins/sdk.js'
import { check } from './data.js'

const registry = 'https://registry.npmjs.org/'
const size = 20
const limit = 512 * 1024

// Only fixed public metadata endpoints. Neither a registry URL nor a tarball
// from a package is used. Bound the decoded bytes even for compressed replies.
async function metadata(request, path, signal) {
  const response = await request(registry + path, {
    headers:{accept:'application/json'}, redirect:'error', credentials:'omit', signal,
  })
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    if (response.status === 404) return null
    throw Error('npm metadata unavailable')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > limit) throw Error('npm metadata too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function latest(request, name, signal) {
  const pkg = await metadata(request, encodeURIComponent(name) + '/latest', signal)
  if (pkg?.name !== name || pkg.deprecated) return null
  const integrity = pkg.dist?.integrity
  if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) return null
  let manifest
  try { manifest = defineNpmPlugin(pkg) } catch { return null }
  return { manifest, npm:{name,version:pkg.version,integrity} }
}

const unavailable = () => check(false,'暂时无法读取 npm 插件目录，请稍后重试。',424)

export function npmDirectory(request = fetch) {
  async function search(offset) {
    const signal = AbortSignal.timeout(8000)
    const query = new URLSearchParams({text:'keywords:' + pluginKeyword, size, from:offset})
    const data = await metadata(request, '-/v1/search?' + query, signal).catch(unavailable)
    if (!Array.isArray(data?.objects) || data.objects.length > size ||
        !Number.isSafeInteger(data.total) || data.total < 0) unavailable()
    const names = [...new Set(data.objects.map(row => row?.package?.name).filter(isPackageName))]
    let partial = false
    const plugins = []
    for (let i=0; i<names.length; i+=5) {
      const rows = await Promise.allSettled(names.slice(i,i+5).map(name => latest(request,name,signal)))
      for (const row of rows) {
        if (row.status === 'rejected') partial = true
        else if (row.value) plugins.push({...row.value.manifest,official:false,npm:row.value.npm})
      }
    }
    if (partial && !plugins.length) unavailable()
    const next = offset + data.objects.length
    return {plugins, nextOffset:next > offset && next < data.total ? next : null, ...(partial && {partial})}
  }

  function list(params) {
    const raw = params.get('offset') ?? '0'
    check([...params.keys()].every(k => k === 'offset') && params.getAll('offset').length <= 1 &&
      /^(0|[1-9]\d{0,8})$/.test(raw),'插件分页参数无效。')
    return search(Number(raw))
  }

  // Installation never relies on a cached search hit or on browser-supplied
  // provenance. A changed latest tag, digest or manifest requires fresh consent.
  async function verify({npm, manifest}) {
    check(isPackageName(npm?.name),'请提供有效的 npm 包名。')
    const release = await latest(request,npm.name,AbortSignal.timeout(6000)).catch(unavailable)
    check(release && isDeepStrictEqual(release.npm,npm) && isDeepStrictEqual(release.manifest,manifest),
      'npm 插件已更改或不再符合要求，请刷新目录后重新核对。',409)
    return release
  }
  return {list,verify}
}
