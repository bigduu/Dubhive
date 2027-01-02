import { generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto';
import { join } from 'node:path';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { privateDirectory } from '../../packages/acp/session-home.js';

// Transient requests expire on restart. Only reusable Workspace profiles
// have a durable decryption key, local to a single registered Client.
const modelKeys = new WeakMap();
export async function modelPublicKey(profile,home) {
  if (modelKeys.has(profile)) return modelKeys.get(profile).publicKey;
  home = await realpath(home);
  await privateDirectory(home);
  const file = join(home,'model-key.pk8');
  const info = await lstat(file).catch(e=>{ if (e.code!=='ENOENT') throw e; });
  if (info && (!info.isFile() || info.nlink!==1 || info.size>4096 ||
      info.uid!==process.getuid() || info.mode & 0o077)) throw Error('Unsafe key file');
  let raw;
  if (info) raw = await readFile(file);
  else {
    const pair = generateKeyPairSync('rsa',{modulusLength:2048});
    raw = pair.privateKey.export({format:'der',type:'pkcs8'});
    await writeFile(file,raw,{mode:0o600,flag:'wx'});
  }
  const key = createPrivateKey({key:raw,format:'der',type:'pkcs8'});
  const publicKey = createPublicKey(key).export({format:'der',type:'spki'}).toString('base64');
  const privateKey = await crypto.subtle.importKey('pkcs8',raw,{name:'RSA-OAEP',hash:'SHA-256'},false,['decrypt']);
  modelKeys.set(profile,{privateKey,publicKey});
  return publicKey;
}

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

export async function openConfiguration(profile,{pluginId,revision,operationId,sealed,action,modelProfile}) {
  try {
    const {deviceId} = profile;
    const {privateKey} = (action==='bindModel' ? modelKeys : keys).get(profile);
    const scope = action==='bindModel'
      ? ['model',deviceId,modelProfile.id,modelProfile.model,modelProfile.protocol,modelProfile.trustBridge]
      : action==='catalog' ? ['catalog',deviceId,operationId] : [deviceId,pluginId,revision,operationId];
    const [wrapped,iv,encrypted] = sealed.split('.').map(value=>Buffer.from(value,'base64'));
    const raw = await crypto.subtle.decrypt('RSA-OAEP',privateKey,wrapped);
    if (raw.byteLength!==32) throw Error();
    const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
    const additionalData = Buffer.from(JSON.stringify(scope));
    const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData},key,encrypted);
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw Object.assign(Error('Invalid configuration'),{code:'configuration_failed'});
  }
}
