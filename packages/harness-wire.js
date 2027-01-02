// This module crosses the client/server boundary. Never import ACP launchers here.
// "custom" is explicit only and must never be auto-discovered.
export const HARNESS_IDS = Object.freeze(['bamboo', 'codex', 'claude', 'qoder', 'zcode', 'kimi', 'custom'])

const statuses = ['ready', 'login_required', 'missing_adapter', 'unavailable', 'missing']
const fields = ['id', 'name', 'status', 'version', 'supportsMcp']

// Project explicit fields only. Never spread a local launcher, even on errors.
export function publicHarness({ id, name, status, supportsMcp, version }) {
  return { id, name, status, supportsMcp, ...(version && { version }) }
}

// The receiver rejects additional fields instead of silently dropping them.
// Its field validators also enforce display name and version limits.
export function isHarnessEntry(item) {
  return HARNESS_IDS.includes(item?.id) && statuses.includes(item.status) &&
    typeof item.supportsMcp === 'boolean' && Object.keys(item).every(key => fields.includes(key))
}

export function readyHarness({ harnesses, defaultHarnessId }, id) {
  return harnesses?.find(item => item.id === (id ?? defaultHarnessId) && item.status === 'ready')
}
