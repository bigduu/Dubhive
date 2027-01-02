import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { download } from './official-files.js';
import { verifiedNpmRuntime } from './official-npm.js';

const platform = process.platform + '-' + process.arch;
const sha256 = data => createHash('sha256').update(data).digest('hex');
const exec = promisify(execFile);

// https://code.kimi.ai/kimi-code/binaries/2.12.0/manifest.json
// Pin both the zstd archive and the standalone executable.
const kimi = {
  'darwin-arm64':['ebc55136af72b77aec64f784fbcca88a3d99f6b0aa845c2ada96c1a242029e86','91671eeb96fc967b845aa7b9b6ce5b4d152679fbbaba3b12fc7a84e6b15f5740'],
  'darwin-x64':['badc2d4447d37e717dd50a352860932e725a2021f015d02220fe2ec0640d0712','03fbd628a7fac75b88c00ffe3de2af8729d77566f041425d0fc56f134bdb85b5'],
  'linux-arm64':['5467ce99bcb7e13f0739c39e76cc2526f91ac0c552ce5590c512db8c5e037e6e','db9f488d349125f08371b1215b0943c810d044b37405665bdd9cb9f2d38343db'],
  'linux-x64':['38031d4d0b3d6ef2a87503f39f8dcb352eb6bd2c17dbd8917c34080bb984a04c','0e835a435cf01a6c34b7f60f022801a9ca7bda5f139e45ed9dd281f916b1d56e'],
};

// ZCode 4.2.4 contains the same standalone CLI 0.18.4 in all four
// distributions. Linux offsets address data.tar.xz inside the pinned deb.
// Do not install the desktop, execute package scripts or load bundled plugins.
const zcode = {
  'darwin-arm64':['d0cc4c9e0704c7807d976bb81e8c90fd6d857f2141f3a6b0179a2ec6abed58b4'],
  'darwin-x64':['304b1d0b47cdf0a9de65858edbc784552153c642b242aa36cdb5afa19c6190b8'],
  'linux-arm64':['c32064bd2bbc0c65c2c2b1000ddccbe353385c3912b89b4720d418f604983e3c',80504],
  'linux-x64':['8011443a4128d26c1624fe89f30705853114da752d60c1dc36c7b07cdd086599',80516],
};
const cliHash = '7da17e0bda9fbe01430daaf5309230af15db60b91345c7dd3dbd0e195cd6f47c';
const providerHash = 'bd0b3af1bff95a8ed45e6115d1de27335370e0ef4e8d253e867c7aa21b74b429';
const providerFile = 'provider/zcode-builtin.json';
// The explicit ACP bridge is a community package. Omit the optional
// keyring binding and use only the isolated Client profile.
const bridge = ['zcode-acp-server','@agentclientprotocol/sdk','ws','zod'];

function fail(code) {
  throw Object.assign(new Error(code), {code});
}

// ZCode needs a durable local credential store on headless Clients. Keep the
// key outside the session and provider directories, including on re-login.
export async function zcodeAccountKey(accountRoot) {
  const account = await privateDirectory(accountRoot);
  const file = join(accountRoot,'zcode-credential-key');
  try {
    await writeFile(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077 || info.size !== 64 ||
      info.uid !== process.getuid() || await privateDirectory(accountRoot) !== account) fail('conflict');
  return file;
}

async function kimiBinary(signal) {
  const url = 'https://cdn.kimi.ai/kimi-code/binaries/2.12.0/kimi-code-' + platform + '.zst';
  const compressed = await download(url, 96 * 1024 * 1024, signal);
  if (sha256(compressed) !== kimi[platform][0]) fail('install_failed');
  return Bun.zstdDecompress(compressed);
}

async function zcodeBinary(directory,signal) {
  const [hash,offset] = zcode[platform];
  const base = 'https://cdn-zcode.z.ai/zcode/electron/releases/4.2.4/';
  const file = platform.replace('darwin','mac') + (offset ? '.deb' : '.zip');
  const url = base + platform.replace('darwin','macos') + '/ZCode-4.2.4-' + file;
  const payload = await download(url, 340 * 1024 * 1024, signal);
  if (sha256(payload) !== hash) fail('install_failed');
  const archive = join(directory,'release');
  await writeFile(archive,payload.subarray(offset ?? 0),{flag:'wx',mode:0o600,signal});
  async function extract(name) {
    const args = offset
      ? ['-xJOf',archive,'./opt/ZCode/resources/'+name]
      : ['-p',archive,'ZCode.app/Contents/Resources/'+name];
    const {stdout} = await exec(offset ? '/usr/bin/tar' : '/usr/bin/unzip',args,{
      cwd:directory, env:{PATH:'/usr/bin:/bin'}, signal, timeout:60000,
      encoding:'buffer', maxBuffer:18 * 1024 * 1024,
    });
    return stdout;
  }
  try {
    // The standalone CLI resolves the official provider catalog relative
    // to its script. An ACP handshake alone never loads the catalog.
    const catalog = await extract('config/'+providerFile);
    if (sha256(catalog) !== providerHash) fail('install_failed');
    await mkdir(join(directory,'provider'),{mode:0o700});
    await writeFile(join(directory,providerFile),catalog,{flag:'wx',mode:0o600,signal});
    return await extract('glm/zcode.cjs');
  } finally {
    await unlink(archive);
  }
}

export async function zKimiLauncher({pluginId,directory,install,signal = AbortSignal.timeout(160000)}) {
  const isKimi = pluginId === 'kimi';
  if ((!isKimi && pluginId !== 'zcode') || !kimi[platform] || typeof install !== 'boolean') fail('unsupported');
  const identity = await privateDirectory(directory).catch(() => fail('conflict'));
  const file = isKimi ? 'kimi' : 'zcode.cjs';
  const command = join(directory,file);
  const expected = isKimi ? kimi[platform][1] : cliHash;
  try {
    signal.throwIfAborted();
    if (install) {
      if ((await readdir(directory)).length) fail('conflict');
      const bytes = isKimi ? await kimiBinary(signal) : await zcodeBinary(directory,signal);
      if (sha256(bytes) !== expected || await privateDirectory(directory) !== identity) fail('install_failed');
      await writeFile(command,bytes,{flag:'wx',mode:0o700,signal});
    }
    const info = await lstat(command);
    if (!info.isFile() || info.nlink !== 1 || !(info.mode & 0o100) || info.mode & 0o022 ||
        info.size > 300 * 1024 * 1024 || sha256(await readFile(command,{signal})) !== expected) fail('conflict');
    let result;
    if (isKimi) {
      result = {command,args:['acp'],login:{command,args:['login']}};
    } else {
      const provider = join(directory,'provider');
      await privateDirectory(provider);
      const catalog = join(directory,providerFile);
      const metadata = await lstat(catalog);
      if (!metadata.isFile() || metadata.nlink !== 1 || metadata.mode & 0o022 ||
          metadata.size > 1024 * 1024 || (await readdir(provider)).length !== 1 ||
          sha256(await readFile(catalog,{signal})) !== providerHash) fail('conflict');
      const dir = join(directory,'bridge');
      if (install) await mkdir(dir,{mode:0o700});
      await privateDirectory(dir);
      await verifiedNpmRuntime(dir,bridge,install,signal);
      const entry = join(dir,'node_modules/zcode-acp-server/dist/cli.js');
      if (install) await chmod(entry,0o700);
      result = {command:entry,args:['server','--backend','zcode'],zcodeExecutable:command,
        login:{command,args:['login','--no-browser']}};
    }
    const names = await readdir(directory);
    if (names.length !== (isKimi ? 1 : 3) || await privateDirectory(directory) !== identity) fail('conflict');
    return result;
  } catch (error) {
    if (error.code === 'conflict' || error.code === 'missing_dependency') throw error;
    if (install && error.code === 'ENOENT') fail('missing_dependency');
    fail(install ? 'install_failed' : 'conflict');
  }
}
