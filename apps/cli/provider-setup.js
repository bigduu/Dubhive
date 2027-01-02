import { mkdir, readFile, lstat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { providerSettings } from '../../packages/acp/provider-settings.js';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { installedOfficial } from './official-agents.js';
import { configureBamboo } from './bamboo-account.js';
import { configureKimi } from './kimi-account.js';
import { supportsProfile } from '../../packages/agent-plugins/login.js';
import { openConfiguration } from './setup-key.js';

// Read the advertised listener only, never Magpie accounts, routing or keys.
// A wildcard listener is still accessed through the Client's own loopback.
export async function magpiePort() {
  try {
    const file = join(process.env.XDG_CONFIG_HOME || join(homedir(),'.config'),'magpie','gateway.json');
    const info = await lstat(file);
    if (!info.isFile() || info.nlink!==1 || info.size>16384 || info.uid!==process.getuid()) return;
    const {addr} = JSON.parse(await readFile(file,'utf8'));
    const port = Number(/^(?:127\.0\.0\.1|0\.0\.0\.0|\[::\]|localhost):([1-9]\d{0,4})$/.exec(addr)?.[1]);
    if (port<=65535) return port;
  } catch {}
}

async function configureZCode(root,{baseUrl,model,apiKey},signal) {
  const dir = join(root,'.zcode','v2');
  await mkdir(dir,{recursive:true,mode:0o700});
  await privateDirectory(dir);
  const providerId = 'dubhive';
  const rule = {providerId,providerName:'DubHive',config:{group:'standard-personal',
    access:{type:'api-key',apiKey:apiKey || 'local-no-auth'},
    api:{type:'openai-chat-completions',baseUrl},personalModelIds:[model]}};
  const config = {providerConfigRules:{providerRules:[rule]},
    modelConfigRules:{providerModelRules:[],manualProviderModelRules:[]},
    defaultModelSelection:{providerId,modelId:model}};
  await writeFile(join(dir,'provider_config.json'),JSON.stringify({schemaVersion:1,config}),{mode:0o600,flag:'wx',signal});
}

export async function configureAccount(profile,task,record,signal) {
  const {pluginId:id} = task;
  let data = await openConfiguration(profile,task);
  if (task.action==='bindModel') {
    const ref = task.modelProfile;
    if (!supportsProfile(ref,id) || !data || !Object.keys(data).every(k=>['baseUrl','apiKey'].includes(k)) ||
        (ref.protocol==='gemini') !== (data.baseUrl==='')) throw Error('Invalid model profile');
    data = {...data,model:ref.model,provider:['magpie','gemini'].includes(ref.protocol) ? ref.protocol : 'openai',
      ...(id==='zcode' && data.apiKey && {trustBridge:ref.trustBridge})};
  }
  const settings = providerSettings(id,data);
  const {accountRoot,command} = await installedOfficial(id,record,signal);
  if (id==='codex' || id==='claude') {
    await writeFile(join(accountRoot,'.dubhive-model.json'),JSON.stringify(settings),{mode:0o600,flag:'wx',signal});
    return;
  }
  if (settings.provider==='magpie') settings.provider='openai';
  if (id==='bamboo') return configureBamboo(accountRoot,settings,signal,command);
  if (id==='kimi') return configureKimi(accountRoot,settings,signal);
  if (id==='zcode') return configureZCode(accountRoot,settings,signal);
  throw Object.assign(Error('Unsupported provider'),{code:'unsupported'});
}
