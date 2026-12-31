export const maxEvents = 12;
export const maxPreview = 2000;
export const toolKinds = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'switch_mode', 'other']);
export const toolStatuses = new Set(['pending', 'in_progress', 'completed', 'failed']);

// Titles, tool IDs, input, output and metadata can contain private arguments.
// Keep IDs local only long enough to identify status-only follow-up frames.
export function toolActivity() {
  const names = new Map();
  return ({ sessionUpdate, toolCallId: id, kind, status }) => {
    if (typeof id !== 'string' || !id || id.length > 256) return;
    if (sessionUpdate === 'tool_call') {
      names.delete(id);
      if (kind === 'think') return;
      if (names.size >= 64) names.delete(names.keys().next().value);
      names.set(id, toolKinds.has(kind) ? kind : 'other');
      status ??= 'pending';
    }
    const name = names.get(id);
    if (!name || !toolStatuses.has(status) || kind === 'think') return;
    if (status === 'completed' || status === 'failed') names.delete(id);
    return { type: 'tool', name, status };
  };
}
