import { createHash, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import { check } from './local.js';

function serverOrigin(server) {
  if (URL.canParse(server)) {
    const url = new URL(server);
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash &&
        (url.protocol === 'https:' || (local && url.protocol === 'http:'))) return url.origin;
  }
  check(false, '请指定 HTTPS 服务地址或回环地址，例如 http://127.0.0.1:3000。');
}

// A public certificate preview only. No HTTP request, code or device token is
// sent over this socket. The trusted pairing page supplied the expected hash.
function preview({ hostname, port }) {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: hostname, port: Number(port || 443), rejectUnauthorized: false,
      ...(!isIP(hostname) && { servername: hostname }),
    });
    const timer = setTimeout(() => socket.destroy(new Error('timeout')), 8000);
    socket.once('error', reject);
    socket.once('close', () => { clearTimeout(timer); reject(new Error('closed')); });
    socket.once('secureConnect', () => {
      try { resolve(new X509Certificate(socket.getPeerCertificate().raw)); }
      catch (error) { reject(error); }
      finally { socket.destroy(); }
    });
  });
}

export async function endpoint(address, pin) {
  const server = serverOrigin(address);
  if (pin === undefined) return { server };
  check(server.startsWith('https://') && /^[0-9a-f]{64}$/.test(pin), '设备证书指纹或 HTTPS 地址无效。');
  const url = new URL(server);
  const leaf = await preview(url).catch(() => check(false, '无法连接设备服务，请检查网络和服务地址。'));
  check(createHash('sha256').update(leaf.raw).digest('hex') === pin, '设备服务证书已变化，请在项目内重新核对指纹。');
  check((isIP(url.hostname) ? leaf.checkIP(url.hostname) : leaf.checkHost(url.hostname)) &&
    Date.parse(leaf.validFrom) <= Date.now() && Date.parse(leaf.validTo) > Date.now(),
    '设备服务证书名称或有效期不匹配。');
  return { server, certificate: leaf.toString(), pin };
}

// Require both a trusted chain and the exact leaf authorized at registration.
// This trust setting belongs to this device, never to the process or OS.
export function transport({ certificate, pin }) {
  if (!certificate && !pin) return {};
  check(certificate && pin, '设备服务证书记录不完整。');
  return { tls: {
    ca: certificate, rejectUnauthorized: true,
    checkServerIdentity(_hostname, peer) {
      if (!peer.raw || createHash('sha256').update(peer.raw).digest('hex') !== pin) {
        return new Error('设备证书指纹不匹配。');
      }
    },
  } };
}
