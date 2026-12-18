// Test fixtures for stores retired in stage 7: after writing their JSON files into a temp root, import them into its database exactly as the owner's
// cutover does (the Python importer, tests/python/seed_store.py). Name the stores to import only those (a stale file of another store would otherwise
// roll that store back).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readApplicationsDocument } from '../../../scripts/master-store.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

export function cutOver(root, ...stores) {
  execFileSync('python3', [path.join(repo, 'tests/python/seed_store.py'), path.join(root, 'data'), ...stores], { stdio: ['ignore', 'ignore', 'inherit'] })
}

const APPS = 'data/applications/applications.json'
/** Put `content` (a document or raw text) in the tracker's file and import it. */
export function writeApplications(root, content) {
  fs.mkdirSync(path.dirname(path.join(root, APPS)), { recursive: true })
  fs.writeFileSync(path.join(root, APPS), typeof content === 'string' ? content : JSON.stringify(content))
  cutOver(root, 'applications')
}
/** The tracker as the database holds it: the document, its bytes (for "nothing changed" checks), or null when there is none. */
export const applicationsDoc = (root) => readApplicationsDocument(root)
export const applicationsBytes = (root) => (applicationsDoc(root) === null ? null : Buffer.from(JSON.stringify(applicationsDoc(root))))
