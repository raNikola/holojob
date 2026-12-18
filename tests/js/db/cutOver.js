// Test fixtures for stores retired in stage 7: after writing their JSON files into a temp root, import them into its database exactly as the owner's
// cutover does (the Python importer, tests/python/seed_store.py). Calling it again re-imports the files.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

export function cutOver(root) {
  execFileSync('python3', [path.join(repo, 'tests/python/seed_store.py'), path.join(root, 'data')], { stdio: ['ignore', 'ignore', 'inherit'] })
}
