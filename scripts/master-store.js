// A store that is master in the database (flag `sqlite`, stage 3) as the Node side sees it: its revision, the one thing the list cache needs because the
// frozen JSON file no longer moves. The Python writers bump `master/<flag>.revision` in the same transaction as each write (python/storage/master.py).
import path from 'node:path'
import { openStoreDb, storageBackend } from './db/storage.js'

const dataDirOf = (root) => path.join(root, 'data')

/** True when the store's flag is `sqlite`. A bad storage.json throws (never "false": that would read the frozen file). */
export const isMaster = (root, flag) => storageBackend(dataDirOf(root), flag) === 'sqlite'

/** '' while the store is a file; `db:<revision>` once it is master. Reads one small row. */
export function masterStamp(root, flag) {
  if (!isMaster(root, flag)) return ''
  const row = openStoreDb(dataDirOf(root)).prepare("SELECT value_json FROM store_docs WHERE store = 'master' AND key = ?").get(`${flag}.revision`)
  return `db:${row?.value_json ?? '0'}`
}
