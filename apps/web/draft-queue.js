// Serialize writes and subsequent opens of the same editor, including Escape
// followed immediately by New. Nothing is kept in browser storage.
const pending = new Map()
export function enqueue(key, task) {
  const done = (pending.get(key) ?? Promise.resolve()).then(task)
  pending.set(key,done)
  done.finally(() => { if (pending.get(key) === done) pending.delete(key) })
  return done
}
