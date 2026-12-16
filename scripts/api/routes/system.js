/**
 * /api routes: App configuration, the demo bundle, the Claude Code login and the pipeline health.
 *
 * Storage: `getDemoBootstrap` and `getPipelineHealth` read the profile, intelligence and job files directly (inline fs, no store module).
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import fs from 'node:fs'
import { getDiscoveryStatus } from '../../run-discovery.js'
import { getScoringStatus } from '../../run-scoring.js'
import { getTailorStatus } from '../../run-tailor.js'
import { checkClaudeAuth, ensureClaudeLogin } from '../../claude-auth.js'
import { PROFILE_PATH } from '../../save-profile.js'
import { INTELLIGENCE_PATH } from '../../save-intelligence.js'
import { getAppConfig, getDemoBootstrap } from '../app-config.js'
import { sendJson } from '../http.js'
import { JOBS_PATH, SCORED_PATH } from '../paths.js'
import { jobsFileExists, jobsFileMtime, readJobsMeta } from '../../master-store.js'

function fileMtime(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs
  } catch {
    return null
  }
}

export function getPipelineHealth() {
  const discovery = getDiscoveryStatus()
  const scoring = getScoringStatus()
  const tailor = getTailorStatus()
  let scoredMeta = null
  if (jobsFileExists(SCORED_PATH)) {
    try {
      scoredMeta = readJobsMeta(SCORED_PATH)
    } catch {
      // ignore
    }
  }
  let discoveredMeta = null
  if (fs.existsSync(JOBS_PATH)) {
    try {
      discoveredMeta = JSON.parse(fs.readFileSync(JOBS_PATH, 'utf-8')).meta
    } catch {
      // ignore
    }
  }
  return {
    available: true,
    profile: { exists: fs.existsSync(PROFILE_PATH), path: PROFILE_PATH },
    intelligence: { exists: fs.existsSync(INTELLIGENCE_PATH), path: INTELLIGENCE_PATH },
    discovery: {
      ...discovery,
      generatedAt: discoveredMeta?.generatedAt ?? discovery.lastRunAt,
      mtime: fileMtime(JOBS_PATH),
    },
    scoring: {
      ...scoring,
      generatedAt: scoredMeta?.generatedAt ?? scoring.lastRunAt,
      mtime: jobsFileMtime(SCORED_PATH),
    },
    tailoring: tailor,
  }
}

/** App configuration and the demo bundle. */
export const appRoutes = [
  {
    id: 'system.config',
    access: 'private',
    methods: ['GET'],
    path: '/api/config',
    handle(req, res) {
      sendJson(res, 200, getAppConfig())
      return true
    },
  },
  {
    id: 'system.demo-bootstrap',
    access: 'private',
    methods: ['GET'],
    path: '/api/demo/bootstrap',
    handle(req, res) {
      const bundle = getDemoBootstrap()
      if (!bundle) {
        sendJson(res, 404, { error: 'Demo bootstrap data not available' })
        return true
      }
      sendJson(res, 200, bundle)
      return true
    },
  },
]

/** The Claude Code login (status and the login helper). */
export const claudeRoutes = [
  {
    id: 'system.claude-status',
    access: 'private',
    methods: ['GET'],
    path: '/api/claude/status',
    handle(req, res) {
      sendJson(res, 200, checkClaudeAuth())
      return true
    },
  },
  {
    id: 'system.claude-login',
    access: 'private',
    methods: ['POST'],
    path: '/api/claude/login',
    async handle(req, res) {
      const status = await ensureClaudeLogin()
      sendJson(res, 200, status)
      return true
    },
  },
]

/** Pipeline health. */
export const healthRoutes = [
  {
    id: 'system.health',
    access: 'public',
    methods: ['GET'],
    path: '/api/health',
    handle(req, res) {
      sendJson(res, 200, { ok: true }) // nothing else: it is the one answer an unauthenticated caller gets (the health check, the app's availability probe)
      return true
    },
  },
  {
    id: 'system.pipeline-health',
    access: 'private',
    methods: ['GET'],
    path: '/api/pipeline/health',
    handle(req, res) {
      sendJson(res, 200, getPipelineHealth())
      return true
    },
  },
]
