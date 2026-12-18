// Which one-time browser imports the server has verified at least once (table server_imports). Informational: the server cannot know how many browsers the owner uses.
import { openStoreDb } from './db/storage.js'

/** Inside the write transaction of an import that verified. */
export function recordImport(db, domain, at) {
  db.prepare(`INSERT INTO server_imports (domain, first_at, last_at, count) VALUES (?, ?, ?, 1)
    ON CONFLICT (domain) DO UPDATE SET last_at = excluded.last_at, count = count + 1`).run(domain, at, at)
}

/** { first, last } of the domain's verified imports, or null. */
export function importedAt(dataDir, domain) {
  const row = openStoreDb(dataDir).prepare('SELECT first_at, last_at FROM server_imports WHERE domain = ?').get(domain)
  return row ? { first: row.first_at, last: row.last_at } : null
}
