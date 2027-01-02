import { lstat, readFile, writeFile } from 'node:fs/promises';
import { providerSettings } from './provider-settings.js';
import { join } from 'node:path';

async function privateText(path) {
  let info;
  try { info = await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!info.isFile() || info.nlink !== 1 || info.size > 4096 || info.mode & 0o077 ||
      (process.getuid && info.uid !== process.getuid())) throw Error('Unexpected model file');
  return readFile(path, 'utf8');
}

// Dedicated account settings. Do not import an existing desktop login.
export async function localModel(accountRoot) {
  const text = await privateText(join(accountRoot,'.dubhive-model.json'));
  if (text === undefined) return;
  return providerSettings('compatible',JSON.parse(text));
}

async function pin(path,value) {
  const prior = await privateText(path);
  if (prior === undefined) return writeFile(path,value,{mode:0o600,flag:'wx'});
  if (prior !== value) throw Error('Session provider changed');
}

export async function configureModel(client, id, root, env) {
  if (!client.accountRoot || !['codex','claude'].includes(id)) return;
  const selected = await localModel(client.accountRoot);
  // A cold restart must not transfer one account's history to another provider.
  await pin(join(root,'.dubhive-provider'),JSON.stringify([id,selected && {baseUrl:selected.baseUrl,model:selected.model}]));
  if (!selected) return;
  const {baseUrl,model,apiKey} = selected;
  if (id === 'codex') {
    if (apiKey) env.DUBHIVE_MODEL_KEY = apiKey;
    await pin(join(env.CODEX_HOME,'config.toml'),`model = "${model}"
model_provider = "local"
model_context_window = 32768
sandbox_mode = "read-only"
approval_policy = "never"
[model_providers.local]
name = "Local"
base_url = ${JSON.stringify(baseUrl)}
wire_api = "responses"
requires_openai_auth = false${apiKey ? '\nenv_key = "DUBHIVE_MODEL_KEY"' : ''}
`);
  } else {
    Object.assign(env,{
      ANTHROPIC_BASE_URL:baseUrl.replace(/(?:\/v1)?\/?$/,''),
      ...(apiKey ? {ANTHROPIC_API_KEY:apiKey} : {ANTHROPIC_AUTH_TOKEN:'local-no-auth'}),
      ANTHROPIC_MODEL:model, ANTHROPIC_DEFAULT_HAIKU_MODEL:model,
      ANTHROPIC_DEFAULT_SONNET_MODEL:model, ANTHROPIC_DEFAULT_OPUS_MODEL:model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
    });
  }
  return model;
}
