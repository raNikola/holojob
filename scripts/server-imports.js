// Which one-time browser imports the server has verified at least once (table server_imports). Informational: the server cannot know how many browsers the owner uses.
import { openStoreDb } from './db/storage.js'

/** { first, last } of the domain's verified imports, or null. */
export function importedAt(dataDir, domain) {
  const row = openStoreDb(dataDir).prepare('SELECT first_at, last_at FROM server_imports WHERE domain = ?').get(domain)
  return row ? { first: row.first_at, last: row.last_at } : null
}
