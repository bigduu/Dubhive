import { chmod, lstat, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { download, verify } from './official-files.js';

// npm archive digest and native executable digest for the same release.
const builds = {
  'darwin-arm64':['aarch64-apple-darwin',
    'noeoKzriQnwLsKIlCcSiLyEmGxTOjsAQPnPVtCND4KGg2XyrJnhIZTPn29KkjztFKAdATaGK4B0TebcoLeDICA==',
    '0seExT8z9fohwONVrg6ggJDlnbE65IKRYC+PbGCucSHUZcg+dIL5700onFXOrv4iEruK3c0kvREoytaJ2js+eA=='],
  'linux-x64':['x86_64-unknown-linux-gnu',
    'pLofjY2I2nwDxt6EO/LrLzwRGNXzlGCjA7wde5HGMCwY4nbA6MYstMz5HkNjaaTIRqvba/7A39EdMQBQSar1ug==',
    'Q1p6Y3xgcK4FxVy7G6bGpRCuatFFGa8gNyBJeIK7jCQHJJbuBAdRcTSw+ugaop3g6s8Wq/KAgoeBA5kpk5ng/A=='],
  'linux-arm64':['aarch64-unknown-linux-gnu',
    'alohWXSpGVY5AIpdj8shOIPuukaG3nbnlS00OApH73KJ3wVM3MRjQ/clQGt4RKvLkgFA+qm27xelL8aFe0EBsg==',
    'GY+2J9qY2WMC6FyHCi9Wg0qAfmd657aOzhwi1O8C3P2Kdvvv/YO0Syy+08mDLMrEXw/hxXcGTzegpH8DCZ3DdA=='],
};
export const bambooTarget = process.platform+'-'+process.arch;
export const supportsBamboo = Object.hasOwn(builds,bambooTarget);

export async function bambooLauncher({directory,install,signal}) {
  if (!supportsBamboo) throw Object.assign(Error(), {code:'unsupported'});
  const [target, archive, digest] = builds[bambooTarget];
  const command = join(directory,'bamboo');
  if (install) {
    const pkg = 'bamboo-agent-'+bambooTarget;
    const data = await download('https://registry.npmjs.org/@bigduu/'+pkg+'/-/'+pkg+'-2027.1.1.tgz',160*1024*1024,signal);
    verify(data,archive);
    signal.throwIfAborted();
    await new Bun.Archive(data).extract(directory);
    await rename(join(directory,'package/bin/bamboo-'+target),command);
    await rm(join(directory,'package'),{recursive:true});
    await chmod(command,0o700);
  }
  const file = await lstat(command);
  if (!file.isFile() || file.size > 350000000 || file.nlink !== 1 || file.mode & 0o022 ||
      (await readdir(directory)).length !== 1) throw Object.assign(Error(),{code:'conflict'});
  verify(await readFile(command,{signal}),digest);
  return {command,args:['acp','--isolated'],login:{command,args:['init']}};
}
