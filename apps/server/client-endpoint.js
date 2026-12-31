import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'
import { check, digest } from './data.js'

// Keep the identity stable across restarts. Do not silently replace damaged
// material: clients trust the fingerprint from the authenticated pairing page.
function identity(home, hostname) {
  const root = join(home, 'client-tls')
  const file = join(root, digest(hostname) + '.json')
  if (!existsSync(file)) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const tmp = mkdtempSync(join(root, '.new-'))
    try {
      const alt = (isIPv4(hostname) ? 'IP:' : 'DNS:') + hostname
      writeFileSync(join(tmp, 'tls.cnf'), [
        '[req]', 'prompt=no', 'distinguished_name=dn', 'x509_extensions=ext',
        '[dn]', 'CN=Dubhive Client API', '[ext]', 'subjectAltName=' + alt,
        'basicConstraints=critical,CA:FALSE',
        'extendedKeyUsage=serverAuth', '',
      ].join('\n'))
      execFileSync('openssl', ['req', '-new', '-x509', '-sha256', '-days', '825', '-nodes',
        '-newkey', 'rsa:2048', '-keyout', 'key.pem', '-out', 'cert.pem', '-config', 'tls.cnf'], {
        cwd: tmp, stdio: 'ignore', timeout: 15000,
      })
      const key = readFileSync(join(tmp, 'key.pem'), 'utf8')
      const cert = readFileSync(join(tmp, 'cert.pem'), 'utf8')
      const stage = join(tmp, 'identity.json')
      writeFileSync(stage, JSON.stringify({ key, cert }), { mode: 0o600 })
      renameSync(stage, file)
    } catch {
      throw new Error('无法签发设备服务证书，请检查 OpenSSL 和服务端数据目录。')
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  const { key, cert } = JSON.parse(readFileSync(file, 'utf8'))
  const leaf = new X509Certificate(cert)
  check((isIPv4(hostname) ? leaf.checkIP(hostname) : leaf.checkHost(hostname)) &&
    Date.parse(leaf.validTo) > Date.now(), '设备服务证书不匹配或已过期，请检查服务端证书。')
  return { tls: { key, cert }, pin: digest(leaf.raw) }
}

export function clientEndpoint(home, address, bind) {
  if (address == null) return null
  const valid = /^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?\/?$/
  check(valid.test(address) && URL.canParse(address) && isIPv4(bind),
    'DUBHIVE_CLIENT_URL 请填写 HTTPS 地址，DUBHIVE_CLIENT_BIND 请填写 IPv4 监听地址。')
  const url = new URL(address)
  check(url.hostname.length <= 253 && url.hostname !== '0.0.0.0' &&
    url.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)),
    '请使用执行机可以访问的设备服务主机名或 IP 地址。')
  return { ...identity(home, url.hostname), hostname: bind, port: Number(url.port || 443),
    origin(port) { url.port = String(port); return url.origin } }
}

export function pairingCommands(result, local, remote) {
  const cmd = origin => './dubhive connect --server ' + origin + ' --code=' + result.code
  result.localConnectCommand = cmd(local)
  result.connectCommand = result.localConnectCommand
  if (remote) {
    result.clientUrl = remote.url
    result.connectCommand = cmd(remote.url) + ' --pin ' + remote.pin
  }
}
