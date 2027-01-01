// Shared transport for project-scoped links. The server enforces each link's grants.
export function projectLink(env) {
  const url = URL.parse(env.DUBHIVE_LINK_URL)
  const key = env.DUBHIVE_LINK_TOKEN
  if (!url || url.username || url.password || url.hash || url.search ||
    !/^\/api\/links\/[a-f0-9-]{36}$/.test(url.pathname) ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) ||
    !/^[\w-]{43}$/.test(key)) throw Error('请配置 DUBHIVE_LINK_URL 和 DUBHIVE_LINK_TOKEN，使用 HTTPS 或本机连接。')
  return async data => {
    const r = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(data)})
    if(!r.ok) throw Error('项目请求失败，HTTP '+r.status)
    return r.json()
  }
}
