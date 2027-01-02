import { usageReader } from './storage/assignment-index.js'

// Only ticket executions, never personal chats, Triage prompts, or human submissions.
// Join on the ticket's current scope so history can't outlive the audience that owns it.
export function usageIndex(db) {
  const read = usageReader(db)
  return actor => {
    // Fetch one extra day for the browser's local midnight at the 90-day boundary.
    const cutoff = new Date(Date.now()-91*86400000).toISOString()
    const agents = new Map()
    const runs = []
    for (const {agent, started, completed, ...run} of read(actor, cutoff)) {
      // Use an already visible run as the group key. No resource IDs or credentials.
      if (!agents.has(agent)) agents.set(agent, run.id)
      const duration = started && completed ? Math.max(0, Date.parse(completed)-Date.parse(started)) : null
      runs.push({...run, agent:agents.get(agent), duration})
    }
    return runs
  }
}
