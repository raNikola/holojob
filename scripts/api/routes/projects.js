/**
 * /api routes: Project scan and the two intelligence files (read).
 *
 * Storage: `projects.intelligence` and `projects.candidate-intelligence` read data/intelligence/*.json directly (inline fs).
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getProjectScanStatus, runProjectScan } from '../../run-project-scan.js'
import { readJsonBody } from '../../read-body.js'
import { candidateEnabled, readDoc } from '../../candidate-store.js'
import { getAppConfig, getDemoBootstrap } from '../app-config.js'
import { sendJson } from '../http.js'
import { ROOT } from '../paths.js'

/** Project scan and the two intelligence files it and the profile produce (read). */
export const projectRoutes = [
  {
    id: 'projects.scan',
    access: 'private',
    methods: ['POST'],
    path: '/api/projects/scan',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await runProjectScan({ noLlm: body.noLlm, repos: body.repos })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'projects.status',
    access: 'private',
    methods: ['GET'],
    path: '/api/projects/status',
    handle(req, res) {
      sendJson(res, 200, getProjectScanStatus())
      return true
    },
  },
  {
    id: 'projects.intelligence',
    access: 'private',
    methods: ['GET'],
    path: '/api/projects/intelligence',
    handle(req, res) {
      const intelPath = path.join(ROOT, 'data/intelligence/project-intelligence.json')
      if (!fs.existsSync(intelPath)) {
        sendJson(res, 200, null)
        return true
      }
      try {
        sendJson(res, 200, JSON.parse(fs.readFileSync(intelPath, 'utf-8')))
      } catch {
        sendJson(res, 200, null)
      }
      return true
    },
  },
  {
    id: 'projects.candidate-intelligence',
    access: 'private',
    methods: ['GET'],
    path: '/api/intelligence/candidate',
    handle(req, res) {
      if (getAppConfig().demoMode) {
        const bundle = getDemoBootstrap()
        sendJson(res, 200, bundle?.intelligence ?? null)
        return true
      }
      if (candidateEnabled(ROOT)) {
        sendJson(res, 200, readDoc(ROOT, 'intelligence'))
        return true
      }
      const intelPath = path.join(ROOT, 'data/intelligence/candidate-intelligence.json')
      if (!fs.existsSync(intelPath)) {
        sendJson(res, 200, null)
        return true
      }
      try {
        sendJson(res, 200, JSON.parse(fs.readFileSync(intelPath, 'utf-8')))
      } catch {
        sendJson(res, 200, null)
      }
      return true
    },
  },
]
