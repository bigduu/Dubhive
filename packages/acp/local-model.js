import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

async function privateText(path) {
  let info;
  try { info = await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!info.isFile() || info.nlink !== 1 || info.size > 2048 || info.mode & 0o077 ||
      (process.getuid && info.uid !== process.getuid())) throw Error('Unexpected model file');
  return readFile(path, 'utf8');
}

// The machine owner may opt in to a local OpenAI / Anthropic-compatible
// endpoint. Never mount a credential or import arbitrary provider settings.
export async function localModel(accountRoot) {
  const text = await privateText(join(accountRoot,'.dubhive-model.json'));
  if (text === undefined) return;
  const data = JSON.parse(text);
  const {baseUrl,model} = data;
  if (Object.keys(data).length !== 2 || typeof model !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model) || model.includes('//') ||
      typeof baseUrl !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(baseUrl) ||
      new URL(baseUrl).href !== baseUrl) throw Error('Invalid local model configuration');
  return {baseUrl,model};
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
  await pin(join(root,'.dubhive-provider'),JSON.stringify([id,selected]));
  if (!selected) return;
  const {baseUrl,model} = selected;
  if (id === 'codex') {
    await pin(join(env.CODEX_HOME,'config.toml'),`model = "${model}"
model_provider = "local"
model_context_window = 32768
sandbox_mode = "read-only"
approval_policy = "never"
[model_providers.local]
name = "Local"
base_url = "${baseUrl}"
wire_api = "responses"
requires_openai_auth = false
`);
  } else {
    Object.assign(env,{
      ANTHROPIC_BASE_URL:new URL(baseUrl).origin,
      ANTHROPIC_AUTH_TOKEN:'local-no-auth',
      ANTHROPIC_MODEL:model, ANTHROPIC_DEFAULT_HAIKU_MODEL:model,
      ANTHROPIC_DEFAULT_SONNET_MODEL:model, ANTHROPIC_DEFAULT_OPUS_MODEL:model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
    });
  }
  return model;
}

