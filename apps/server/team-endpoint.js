import { createPrivateKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { check } from './data.js'

// A browser needs a certificate it trusts. The device API's pinned identity
// is deliberately separate. Never substitute plain HTTP or a generated key.
export function teamEndpoint(address, bind, certPath, keyPath) {
  if (address == null && certPath == null && keyPath == null) return null
  check(/^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?\/?$/.test(address) && URL.canParse(address) && isIPv4(bind),
    'DUBHIVE_TEAM_URL 请填写 HTTPS 地址，DUBHIVE_TEAM_BIND 请填写 IPv4 监听地址。')
  const url = new URL(address)
  check(url.hostname !== '0.0.0.0' && url.hostname.length <= 253 &&
    url.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)),
    '请使用团队成员可以访问的主机名或 IP 地址。')
  check(certPath && keyPath, '请同时指定 DUBHIVE_TEAM_CERT 和 DUBHIVE_TEAM_KEY 的 PEM 文件路径。')
  try {
    const cert = readFileSync(certPath, 'utf8')
    const key = readFileSync(keyPath, 'utf8')
    const leaf = new X509Certificate(cert)
    const matches = isIPv4(url.hostname) ? leaf.checkIP(url.hostname) : leaf.checkHost(url.hostname)
    if (!matches || Date.parse(leaf.validFrom) > Date.now() || Date.parse(leaf.validTo) <= Date.now()
        || !leaf.checkPrivateKey(createPrivateKey(key))) throw new Error()
    return { hostname: bind, port: Number(url.port || 443), tls: { key, cert },
      origin(port) { url.port = String(port); return url.origin } }
  } catch {
    throw new Error('无法启用团队访问，请检查证书域名、有效期、证书链和匹配的私钥。')
  }
}

// Bound remote password work separately from the local recovery listener.
// Only the direct TCP peer counts, never headers supplied by the browser.
export function teamSignInGuard() {
  const clients = new Map()
  let active = 0
  return async (peer, issue) => {
    const now = Date.now()
    let state = clients.get(peer)
    if (!state || now >= state.until) {
      if (clients.size >= 2048) {
        for (const [key, entry] of clients) if (now >= entry.until) clients.delete(key)
        check(clients.size < 2048, '登录请求过多，请稍后重试。', 429)
      }
      state = { until: now + 60000, failures: 0 }
      clients.set(peer, state)
    }
    check(active < 8 && state.failures < 12, '登录请求过多，请稍后重试。', 429)
    active++
    try { return await issue() }
    catch (error) { state.failures++; throw error }
    finally { active-- }
  }
}
