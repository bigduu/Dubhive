import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { privateDirectory } from '../../packages/acp/session-home.js';

// Kimi Code 2.12 requires a named model and a key even for a local server.
// Quote model aliases as TOML keys so dots and slashes stay literal.
export async function configureKimi(accountRoot, {baseUrl,model,apiKey}, signal) {
  signal.throwIfAborted();
  const account = await privateDirectory(accountRoot);
  if (!apiKey && !['127.0.0.1','localhost','[::1]'].includes(new URL(baseUrl).hostname))
    throw Object.assign(Error('login_required'), {code:'login_required'});
  const alias = JSON.stringify(model);
  const config = `default_model = ${alias}

[providers.dubhive]
type = "openai"
base_url = ${JSON.stringify(baseUrl)}
api_key = ${JSON.stringify(apiKey || 'local-no-auth')}

[models.${alias}]
provider = "dubhive"
model = ${alias}
max_context_size = 32768
`;
  const home = join(accountRoot,'.kimi-code');
  await mkdir(home,{mode:0o700});
  await privateDirectory(home);
  if (await privateDirectory(accountRoot) !== account) throw Error('Account directory changed');
  await writeFile(join(home,'config.toml'),config,{mode:0o600,flag:'wx',signal});
}
