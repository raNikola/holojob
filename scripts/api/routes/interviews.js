/**
 * /api routes: Stored interview preparation files.
 *
 * Storage: reads data/interviews/<job>/interview_prep.json directly (inline fs).
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import fs from 'node:fs'
import path from 'node:path'
import { sendJson } from '../http.js'
import { ROOT } from '../paths.js'

/** Stored interview preparation files. */
export const interviewRoutes = [
  {
    id: 'interviews.prep',
    access: 'private',
    methods: ['GET'],
    prefix: '/api/interviews/',
    handle(req, res, url) {
      const parts = url.replace('/api/interviews/', '').split('/')
      if (parts.length === 2 && parts[1] === 'interview_prep.json') {
        const filePath = path.join(ROOT, 'data/interviews', path.basename(parts[0]), 'interview_prep.json')
        if (fs.existsSync(filePath)) {
          sendJson(res, 200, JSON.parse(fs.readFileSync(filePath, 'utf-8')))
          return true
        }
        sendJson(res, 404, { error: 'Not found' })
        return true
      }
    return false
    },
  },
]
