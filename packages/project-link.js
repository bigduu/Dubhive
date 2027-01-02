// Bind the destination and bearer token once. Adapters cannot override either per event.
export function linkTransport(endpoint, token, {hook = false} = {}) {
  const url = URL.parse(endpoint)
  const path = hook ? /^\/api\/(?:hooks|links)\/[a-f0-9-]{36}$/ : /^\/api\/links\/[a-f0-9-]{36}$/
  const local = ['localhost','127.0.0.1'].includes(url?.hostname) || (!hook && url?.hostname === '[::1]')
  if (!url || url.username || url.password || url.hash || url.search || !path.test(url.pathname) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || !/^[\w-]{43}$/.test(token))
    throw Error(hook ? 'Check DUBHIVE_HOOK_TOKEN and use a local or HTTPS DubHive hook URL' :
      '请配置 DUBHIVE_LINK_URL 和 DUBHIVE_LINK_TOKEN，使用 HTTPS 或本机连接。')
  const headers = {'content-type':'application/json',authorization:'Bearer ' + token}
  return {
    project: url.pathname.startsWith('/api/links/'),
    post: body => fetch(url, {method:'POST',headers,body,redirect:hook ? 'manual' : 'error',
      signal:AbortSignal.timeout(hook ? 2000 : 10000)}),
  }
}

export function projectLink(env) {
  const {post} = linkTransport(env.DUBHIVE_LINK_URL,env.DUBHIVE_LINK_TOKEN)
  return async data => {
    const r = await post(JSON.stringify(data))
    if (!r.ok) throw Error('项目请求失败，HTTP ' + r.status)
    return r.json()
  }
}
