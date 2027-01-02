// Bind persistent profiles and one-shot requests to separate keys and purposes.
export function sealConfiguration(key,{deviceId,pluginId,revision,operationId},settings) {
  return seal(key,[deviceId,pluginId,revision,operationId],settings)
}
export function sealCatalog(key,{deviceId,operationId},settings) {
  return seal(key,["catalog",deviceId,operationId],settings)
}
export function sealModelProfile(key,{deviceId,id,model,protocol,trustBridge},settings) {
  return seal(key,["model",deviceId,id,model,protocol,trustBridge],settings)
}

async function seal(setupKey,scope,settings) {
  if (!globalThis.crypto?.subtle) throw Error("请通过 HTTPS 或本机回环地址打开 DubHive。")
  const encode = new TextEncoder()
  const publicKey = await crypto.subtle.importKey('spki',Uint8Array.from(atob(setupKey),c=>c.charCodeAt(0)),
    {name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt'])
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const additionalData = encode.encode(JSON.stringify(scope))
  const encrypted = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,encode.encode(JSON.stringify(settings)))
  const wrapped = await crypto.subtle.encrypt('RSA-OAEP',publicKey,raw)
  return [wrapped,iv,encrypted].map(bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)))).join('.')
}
