// Public metadata only. Login commands and account paths stay on the Client.
export const webProviders = Object.freeze(['codex','claude','qoder','zcode','kimi'])
export const configurableProviders = Object.freeze(['bamboo','kimi','codex','claude','zcode'])

export function supportsProfile({protocol,trustBridge},id) {
  if (!configurableProviders.includes(id) || id==='zcode' && trustBridge!==true) return false
  return protocol==='magpie' || protocol==='openai' && id!=='claude' ||
    protocol==='anthropic' && id==='claude' || protocol==='gemini' && id==='bamboo'
}

export function sealedConfiguration(value) {
  return typeof value==='string' && value.length<=8192 &&
    /^[a-zA-Z0-9+/]{342}==\.[a-zA-Z0-9+/]{16}\.[a-zA-Z0-9+/]{24,}={0,2}$/.test(value)
}

// Only a provider's browser entry point may be displayed. OAuth callbacks,
// credentials, raw stdout and URLs supplied by a user are never accepted.
export function loginLink(id,value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\#]/.test(value) || !URL.canParse(value)) return
  const url = new URL(value)
  if (url.username || url.password || url.href !== value) return
  if (id === 'kimi' && ['https://www.kimi.com','https://www.kimi.ai'].includes(url.origin) &&
      url.pathname==='/code/authorize_device' && url.searchParams.size===1 &&
      /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(url.searchParams.get('user_code') ?? '')) return url.href
  if (id === 'qoder' && url.origin === 'https://qoder.com' && url.pathname === '/device/selectAccounts') {
    const keys = ['challenge','challenge_method','client_id','machine_id','nonce','sourceType']
    const get = key=>url.searchParams.get(key) ?? ''
    if (url.searchParams.size === keys.length && keys.every(key=>get(key)) &&
        ['client_id','machine_id','nonce'].every(k=>/^[0-9a-f-]{36}$/.test(get(k))) &&
        /^[A-Za-z0-9_-]{43}$/.test(get('challenge')) && get('challenge_method')==='S256' &&
        get('sourceType')==='CLI') return url.href
  }
  if (id === 'zcode' && url.origin === 'https://chat.z.ai' && url.pathname === '/api/oauth/authorize') {
    const p = url.searchParams
    if (p.size===4 && p.get('redirect_uri')==='https://zcode.z.ai/api/v1/oauth/cli/callback/zai' &&
      p.get('response_type')==='code' && ['client_id','state'].every(k=>/^[\w.~-]{1,256}$/.test(p.get(k) ?? ''))) return url.href
  }
}
