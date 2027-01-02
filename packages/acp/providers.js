// Client only. Every discoverable launcher declares its session layout and
// which provider environment it may inherit. Raw CLIs are presence hints only.
export const providers = [
  {
    id: 'bamboo', sessionMcp: false, name: 'Bamboo', commands: ['bamboo'], args: ['acp', '--isolated'],
    home: 'BAMBOO_DATA_DIR', dir: '.bamboo', prefixes: ['BAMBOO_'], files: [],
  },
  {
    id: 'codex', sessionMcp: true, name: 'Codex', commands: ['codex-acp'], raw: 'codex',
    home: 'CODEX_HOME', dir: '.codex', prefixes: ['OPENAI_', 'CODEX_'], files: ['auth.json'],
  },
  {
    id: 'claude', sessionMcp: true, name: 'Claude Code', commands: ['claude-agent-acp', 'claude-code-acp'], raw: 'claude',
    home: 'CLAUDE_CONFIG_DIR', dir: '.claude', prefixes: ['ANTHROPIC_', 'CLAUDE_'],
    files: ['.credentials.json', 'settings.json'],
  },
  {
    id: 'qoder', sessionMcp: true, name: 'Qoder', commands: ['qodercli', 'qoder'], args: ['--acp'],
    home: 'QODER_HOME', dir: '.qoder', prefixes: ['QODER_'], files: [],
  },
  {
    id: 'zcode', sessionMcp: true, name: 'ZCode', commands: ['zcode-acp'], raw: 'zcode',
    home: 'ZCODE_HOME', dir: '.zcode', prefixes: ['ZCODE_'], files: [],
  },
  {
    id: 'kimi', sessionMcp: true, name: 'Kimi Code', commands: ['kimi'], args: ['acp'],
    home: 'KIMI_CODE_HOME', dir: '.kimi-code', prefixes: ['KIMI_', 'MOONSHOT_'],
    files: ['config.toml', 'credentials', 'oauth', 'device_id'],
  },
];

export function supportsSessionMcp(id, agentName) {
  // Explicit entrypoints may use a different filename or report a different name.
  if (typeof agentName === 'string' && agentName.toLowerCase() === 'bamboo') return false;
  return id == null || id === 'custom' || providers.some(p => p.id === id && p.sessionMcp);
}
