import { Database } from 'bun:sqlite'

export function openDatabase(path) {
  const db = new Database(path, { create:true })
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  return db
}
