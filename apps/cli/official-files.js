import { createHash } from 'node:crypto';

export function verify(data, base64Sha512) {
  if (createHash('sha512').update(data).digest('base64') !== base64Sha512)
    throw Object.assign(new Error('Invalid package digest'), { code:'install_failed' });
}

// Only public, version-pinned archives can use the mirror. Credentials,
// plugin metadata and discovery requests never pass through this path.
export async function download(url, limit, signal) {
  if (url.startsWith('https://registry.npmjs.org/') && process.env.DUBHIVE_NPM_MIRROR !== 'off') {
    const mirror = url.replace('https://registry.npmjs.org/', 'https://registry.npmmirror.com/');
    try {
      return await read(mirror, limit, signal, true);
    } catch (error) {
      if (!error.retryOrigin || signal?.aborted || process.env.DUBHIVE_NPM_MIRROR === 'only') throw error;
    }
  }
  return read(url, limit, signal);
}

async function read(url, limit, signal, mirror = false) {
  const options = { signal, redirect:'manual', credentials:'omit', proxy:'' };
  const request = async target => {
    const connect = new AbortController();
    const timer = setTimeout(() => connect.abort(), mirror ? 12000 : 30000);
    try {
      return await fetch(target, { ...options, signal:AbortSignal.any([connect.signal,signal].filter(Boolean)) });
    } catch {
      throw Object.assign(new Error('Download unavailable'), { retryOrigin:true });
    } finally { clearTimeout(timer); }
  };
  let response = await request(url);
  if (mirror && [301,302,307,308].includes(response.status)) {
    await response.body?.cancel();
    const target = new URL(response.headers.get('location'), url);
    if (target.origin !== 'https://cdn.npmmirror.com' || target.username || target.password)
      throw Error('Unexpected redirect');
    response = await request(target);
  }
  if ([404,408,429,502,503,504].includes(response.status)) {
    await response.body?.cancel();
    throw Object.assign(new Error('Archive not available'), {retryOrigin:true});
  }
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw Error();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
