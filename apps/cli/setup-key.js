// One key pair per daemon, never serialized to a profile or a journal.
const keys = new WeakMap();

export async function setupPublicKey(profile) {
  if (!keys.has(profile)) {
    const pair = await crypto.subtle.generateKey({
      name:'RSA-OAEP',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),
    },false,['encrypt','decrypt']);
    const bytes = await crypto.subtle.exportKey('spki',pair.publicKey);
    keys.set(profile,{privateKey:pair.privateKey,publicKey:Buffer.from(bytes).toString('base64')});
  }
  return keys.get(profile).publicKey;
}

export async function openConfiguration(profile,{pluginId,revision,operationId,sealed}) {
  try {
    const {privateKey} = keys.get(profile);
    const [wrapped,iv,encrypted] = sealed.split('.').map(value=>Buffer.from(value,'base64'));
    const raw = await crypto.subtle.decrypt('RSA-OAEP',privateKey,wrapped);
    if (raw.byteLength!==32) throw Error();
    const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
    const additionalData = Buffer.from(JSON.stringify([profile.deviceId,pluginId,revision,operationId]));
    const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData},key,encrypted);
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw Object.assign(Error('Invalid configuration'),{code:'configuration_failed'});
  }
}
