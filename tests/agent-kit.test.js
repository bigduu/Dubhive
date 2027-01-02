import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { providers, supportsSessionMcp } from '../packages/acp/providers.js';
import { sessionHome } from '../packages/acp/session-home.js';
import { HARNESS_IDS, isHarnessEntry, publicHarness, readyHarness } from '../packages/harness-wire.js';

test('every built-in has its own session directory and inherits only its provider environment', async () => {
  assert.deepEqual(providers.map(p => p.id), HARNESS_IDS.filter(id => id !== 'custom'));
  const previous = new Map();
  function set(key, value) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    for (const { home, dir, prefixes } of providers) {
      set(home, join(tmpdir(), 'dubhive-no-login', dir));
      for (const prefix of prefixes) set(prefix + 'KIT_FIXTURE', 'local');
    }
    for (const provider of providers) {
      const { env, close } = await sessionHome(provider);
      try {
        for (const { home, dir, prefixes, id } of providers) {
          const selected = id === provider.id;
          assert.equal(env[home], selected && id === 'bamboo' ? process.env[home] : join(env.HOME, dir));
          for (const prefix of prefixes) assert.equal(env[prefix + 'KIT_FIXTURE'], selected ? 'local' : undefined);
        }
      } finally { await close(); }
    }
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('the wire projects only public fields and never falls back from an unavailable choice', () => {
  for (const provider of providers) {
    const local = { ...provider, status: 'ready', supportsMcp: supportsSessionMcp(provider.id, provider.name),
      version: '1.0', command: '/private', searchPath: '/local' };
    const entry = publicHarness(local);
    assert.deepEqual(entry, { id: provider.id, name: provider.name, status: 'ready',
      supportsMcp: provider.id !== 'bamboo', version: '1.0' });
    assert(!isHarnessEntry(local));
    assert(isHarnessEntry(entry));
    const device = { defaultHarnessId: entry.id, harnesses: [entry, { id: 'custom', status: 'login_required' }] };
    assert.equal(readyHarness(device), entry);
    assert.equal(readyHarness(device, 'custom'), undefined);
  }
  assert(!supportsSessionMcp('custom', 'Bamboo'));
  assert(!supportsSessionMcp('bamboo', 'Alias'));
  assert(!supportsSessionMcp('unknown', 'Alias'));
});
