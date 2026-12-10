/**
 * The muted companies as the Node side reads them (python/job_discovery/company_mutes.py is the master and the only writer; see its docstring for the rules).
 * `data/config/company-mutes.json` -> the Set of muted company keys that the list hides (`composeJobList` `mutedKeys`). A missing or unreadable file mutes nothing:
 * a mute is the owner's instruction to hide, never a reason to lose an ad.
 */
import fs from 'node:fs'
import path from 'node:path'
import { employerKey } from '../src/modules/mutes/employerKey.js'

export const mutesFile = (root) => path.join(root, 'data/config/company-mutes.json')

export function readMutedKeys(root) {
  try {
    const doc = JSON.parse(fs.readFileSync(mutesFile(root), 'utf-8'))
    if (!(doc?.version === 1 && doc.muted && typeof doc.muted === 'object')) return new Set()
    // The key is computed from each stored name (the strict employer key), so a file still holding the old keys mutes the same companies before it is migrated.
    return new Set(Object.entries(doc.muted).map(([key, item]) => employerKey(item?.name) ?? key))
  } catch {
    return new Set()
  }
}
