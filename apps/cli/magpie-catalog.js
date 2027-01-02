import { advertisedModels } from '../../packages/harness-wire.js';

const maxBytes = 1024 * 1024;
const recent = [];

// Keep the whole path: Magpie routes by provider/model, sometimes with
// additional slashes. Never forward labels, provider metadata or error bodies.
export async function magpieCatalog({baseUrl,apiKey='',signal}) {
  if (typeof baseUrl !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(baseUrl) ||
      !URL.canParse(baseUrl) || new URL(baseUrl).href !== baseUrl ||
      typeof apiKey !== 'string' || !/^[!-~]{0,1023}$/.test(apiKey)) return {error:'unsupported'};

  // One bound for all ports on this Client. Never cache a catalog across keys.
  const now = performance.now();
  while (recent.length && now - recent[0] >= 1000) recent.shift();
  if (recent.length >= 8 || signal?.aborted) return {error:'offline'};
  recent.push(now);
  const timeout = AbortSignal.timeout(4000);
  try {
    const response = await fetch(baseUrl+'/models',{
      headers:{accept:'application/json',...(apiKey && {authorization:'Bearer '+apiKey})},
      signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
      redirect:'manual', credentials:'omit', proxy:'',
    });
    const {status,body} = response;
    if (status !== 200 || !body || Number(response.headers.get('content-length')) > maxBytes) {
      await body?.cancel();
      if (status === 401 || status === 403) return {error:'auth'};
      return {error:status === 429 || status >= 500 ? 'offline' : 'unsupported'};
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of body) {
      if ((size += chunk.length) > maxBytes) return {error:'unsupported'};
      chunks.push(chunk);
    }
    const rows = JSON.parse(Buffer.concat(chunks,size).toString())?.data;
    if (!Array.isArray(rows)) return {error:'unsupported'};
    const ids = new Set();
    for (const row of rows) {
      const id = row?.id;
      if (typeof id !== 'string' || id === apiKey || (apiKey.length >= 8 && id.includes(apiKey))) continue;
      if (advertisedModels([id]).length) ids.add(id);
      if (ids.size === 64) break;
    }
    return ids.size ? {models:[...ids]} : {error:'empty'};
  } catch (error) {
    return {error:error instanceof SyntaxError ? 'unsupported' : 'offline'};
  }
}
