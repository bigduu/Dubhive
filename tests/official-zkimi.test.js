import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeAcp } from '../packages/acp/index.js';
import { privateDirectory } from '../packages/acp/session-home.js';
import { zKimiLauncher } from '../apps/cli/official-zkimi.js';

function fixture() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(),'dubhive-zkimi-')));
  return {
    directory,
    [Symbol.dispose]() { rmSync(directory,{recursive:true,force:true}); },
  };
}

test('official binary installer refuses an unknown agent or operation before downloading', async () => {
  using f = fixture();
  for (const [pluginId, install] of [['x-kimi',true],['zcode','yes'],['kimi',undefined]]) {
    await expect(zKimiLauncher({pluginId, directory:f.directory, install})).rejects.toMatchObject({code:'unsupported'});
  }
});

for (const pluginId of ['kimi','zcode']) {
  test(pluginId+' installation rejects existing files, unrelated directories and symlinks', async () => {
    using f = fixture();
    const directory = f.directory;
    const name = pluginId === 'kimi' ? 'kimi' : 'zcode.cjs';
    const run = (install,path=directory) => zKimiLauncher({pluginId,directory:path,install});
    writeFileSync(join(directory,name),'unknown',{mode:0o700});
    await expect(run(true)).rejects.toMatchObject({code:'conflict'});
    await expect(run(false)).rejects.toMatchObject({code:'conflict'});
    const link = join(directory,'alias');
    symlinkSync(directory,link);
    await expect(run(true,link)).rejects.toMatchObject({code:'conflict'});
    const other = join(directory,'other');
    mkdirSync(other,{mode:0o700});
    symlinkSync(join(directory,name),join(other,name));
    await expect(run(false,other)).rejects.toMatchObject({code:'conflict'});
  });

  // Opt in to large downloads. The probe runs with an empty, dedicated
  // account on the same host. No global credentials or API keys are needed.
  test.skipIf(process.env.DUBHIVE_TEST_OFFICIAL_ZKIMI !== '1')(pluginId+' accepts only its verified release and initializes ACP',async () => {
    using f = fixture();
    using home = fixture();
    using workspace = fixture();
    const directory = f.directory;
    const cli = await zKimiLauncher({pluginId,directory,install:true});
    expect(await zKimiLauncher({pluginId,directory,install:false})).toEqual(cli);
    const client = {...cli,id:pluginId,accountRoot:home.directory,accountIdentity:await privateDirectory(home.directory)};
    const result = await probeAcp(client,workspace.directory,{timeoutMs:20000});
    expect(result).toMatchObject({
      name:pluginId === 'kimi' ? 'Kimi Code CLI' : 'zcode-acp-server',
      capabilities:{resume:true,model:true},
    });
    const session = probeAcp(client,workspace.directory,{verifySession:true,timeoutMs:20000});
    if (pluginId === 'kimi') await expect(session).rejects.toMatchObject({code:'ACP_AUTH'});
    else expect((await session).name).toBe(result.name);
    writeFileSync(join(directory,'unexpected.js'),'');
    await expect(zKimiLauncher({pluginId,directory,install:false})).rejects.toMatchObject({code:'conflict'});
  },190000);
}
