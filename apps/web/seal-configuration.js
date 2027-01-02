// Client public key is scoped to a single running daemon. The request
// contains only the wrapped key, nonce and encrypted provider settings.
export async function sealConfiguration(setupKey,{deviceId,pluginId,revision,operationId},settings) {
  if (!globalThis.crypto?.subtle) throw Error("请通过 HTTPS 或本机回环地址打开 DubHive。")
  const encode = new TextEncoder()
  const publicKey = await crypto.subtle.importKey('spki',Uint8Array.from(atob(setupKey),c=>c.charCodeAt(0)),
    {name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt'])
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const additionalData = encode.encode(JSON.stringify([deviceId,pluginId,revision,operationId]))
  const encrypted = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,encode.encode(JSON.stringify(settings)))
  const wrapped = await crypto.subtle.encrypt('RSA-OAEP',publicKey,raw)
  return [wrapped,iv,encrypted].map(bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)))).join('.')
}
