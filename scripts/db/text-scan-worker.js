// One thread of the ad-text scan (`text-scan-pool.js`): opens the database read-only for the length of one task, scans its range and answers the ids.
import { parentPort } from 'node:worker_threads'
import { connect } from './connect.js'
import { scanTexts } from './text-scan.js'
import { tx } from './tx.js'

parentPort.on('message', ({ id, file, terms, from, to }) => {
  try {
    const db = connect(file, { readOnly: true })
    try {
      parentPort.postMessage({ id, matches: tx(db, 'read', () => scanTexts(db, terms, from, to)) })
    } finally {
      db.close()
    }
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.message ?? error) })
  }
})
