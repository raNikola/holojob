// The /api route table, as a list (TECH_DEBT TD-03). The expected list below was written from the if-chain of scripts/api-handler.js before it
// was split, in the order of that chain, and is the record of which routes exist: a route added, removed, given another method or path, or moved
// past another one fails here. tests/js/apiRouteInventory.test.js is the behavioural twin (what each route calls and answers); this test also
// covers the routes that read the real data/ folder, which that one cannot drive.
// Adding a route on purpose: add the entry to the table AND a line here AND a row there, in the position it has in the table.
import { describe, expect, it } from 'vitest'
import { describeRoute, matchRoute } from '../../scripts/api/router.js'
import { API_ROUTES, SETTINGS_HANDLERS } from '../../scripts/api/table.js'

const EXPECTED = [
  'auth.status: GET /api/auth/status',
  'auth.login: POST /api/auth/login',
  'auth.logout: POST /api/auth/logout',
  'auth.session: GET /api/auth/session',
  'auth.password: POST /api/auth/password',
  'auth.revoke: POST /api/auth/sessions/revoke',
  'system.config: GET /api/config',
  'system.demo-bootstrap: GET /api/demo/bootstrap',
  'discovery.status: GET /api/discovery/status',
  'discovery.jobs: GET /api/discovery/jobs',
  'discovery.rescrape: POST /api/rescrape',
  'discovery.runs: GET /api/runs',
  'discovery.run: GET /^\\/api\\/runs\\/([^/]+)$/',
  'discovery.rescrape-cancel: POST /api/rescrape/cancel',
  'discovery.rescrape-status: GET /api/rescrape/status',
  'scoring.status: GET /api/scoring/status',
  'scoring.jobs: GET /api/scoring/jobs',
  'scoring.run: POST /api/scoring/run',
  'tailor.status: GET /api/tailor/status',
  'tailor.preview: POST /api/tailor/preview',
  'tailor.stream: POST /api/tailor/stream',
  'tailor.run: POST /api/tailor/run',
  'jobs.ad-fetch: POST /api/jobs/ad/fetch',
  'jobs.ad-ai: POST /api/jobs/ad/ai-preview | /api/jobs/ad/ai-extract',
  'jobs.manual: POST /api/jobs/manual/score | /api/jobs/manual/check | /api/jobs/manual/sync',
  'jobs.manual-delete: POST /api/jobs/manual/delete',
  'jobs.description-paste: POST /api/jobs/description/paste',
  'jobs.employer: POST /api/jobs/employer/*',
  'jobs.kept: POST /api/jobs/kept/rescore | /api/jobs/kept/sync',
  'jobs.import-url: POST /api/jobs/import-url',
  'projects.scan: POST /api/projects/scan',
  'projects.status: GET /api/projects/status',
  'projects.intelligence: GET /api/projects/intelligence',
  'projects.candidate-intelligence: GET /api/intelligence/candidate',
  'system.claude-status: GET /api/claude/status',
  'system.claude-login: POST /api/claude/login',
  'cv.analyze-preview: POST /api/ai/cv-analyze/preview',
  'cv.analyze: POST /api/ai/cv-analyze',
  'store.applications: ANY (every URL)',
  'store.job-state: ANY (every URL)',
  'store.ui-prefs: ANY (every URL)',
  'store.ad-owner-data: ANY (every URL)',
  'store.ai-memory: ANY (every URL)',
  'store.candidate: ANY (every URL)',
  'store.calibration-musts: ANY (every URL)',
  'store.calibration-review: ANY (every URL)',
  'store.job-history: ANY (every URL)',
  'store.job-texts: ANY (every URL)',
  'store.jobs-all: ANY (every URL)',
  'store.job-derived: ANY (every URL)',
  'store.jobs-list: ANY (every URL)',
  'cv.upload: POST /api/cvs',
  'cv.file: ANY /^\\/api\\/cvs\\/([^/]+)(\\/file)?$/',
  'cv.resume-download: GET /api/resumes/*',
  'profile.import-parse: POST /api/profile/import/parse',
  'profile.import-parse-docx: POST /api/profile/import/parse-docx',
  'profile.import-impact: POST /api/profile/import/impact',
  'profile.save: POST /api/profile/save',
  'profile.backup: POST /api/profile/backup',
  'profile.reset: POST /api/profile/reset',
  'profile.intelligence-save: POST /api/intelligence/save',
  'backup.retention: GET|PUT /api/backups/retention',
  'backup.retention-apply: POST /api/backups/retention/apply',
  'backup.export: POST /api/backup/export',
  'backup.import: POST /api/backup/import',
  'system.health: GET /api/health',
  'system.pipeline-health: GET /api/pipeline/health',
  'ai.cover-letter-accept: POST /api/ai/cover-letter/accept',
  'ai.usage: GET /api/ai/usage',
  'ai.status: GET /api/ai/status',
  'ai.models: GET|POST /api/ai/models',
  'ai.findings-check: POST /api/ai/findings/check',
  'ai.chat: POST /api/ai/chat',
  'ai.feature: POST /api/ai/job-analysis | /api/ai/resume-enhance | /api/ai/cover-letter | /api/ai/interview-prep | /api/ai/outreach | /api/ai/company-intelligence | /api/ai/career-strategy | /api/ai/skill-gap | /api/ai/application-strategy',
  'outreach.discover: POST /api/outreach/discover',
  'outreach.generate: POST /api/outreach/generate',
  'outreach.contacts: GET /api/outreach/contacts',
  'outreach.stats: GET /api/outreach/stats',
  'quality.status: GET /api/quality/status',
  'quality.report: GET /api/quality/report',
  'quality.run: POST /api/quality/run',
  'interviews.prep: GET /api/interviews/*',
]

describe('the /api route table', () => {
  it('lists the same routes, with the same methods, in the same order', () => {
    expect(API_ROUTES.map((route) => `${route.id}: ${describeRoute(route)}`)).toEqual(EXPECTED)
  })

  it('the settings and budget handlers run in this order, before the table', () => {
    expect(SETTINGS_HANDLERS.map((h) => h.id)).toEqual(['ai-settings', 'schedules', 'secrets', 'notifications', 'telegram', 'sources', 'watchlist', 'mutes', 'source-analytics', 'update-check'])
  })

  it('every entry has a unique id and a handler; no entry is both a path and a prefix or a pattern', () => {
    const ids = API_ROUTES.map((route) => route.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const route of API_ROUTES) {
      expect(typeof route.handle, route.id).toBe('function')
      expect([route.path, route.prefix, route.regex].filter((x) => x !== undefined).length, route.id).toBeLessThanOrEqual(1)
      if (route.methods) expect(route.methods.every((m) => /^[A-Z]+$/.test(m)), route.id).toBe(true)
    }
  })

  it('matching compares the method exactly and ignores nothing else', () => {
    const route = API_ROUTES.find((r) => r.id === 'ai.models')
    expect(matchRoute(route, 'GET', '/api/ai/models')).toBeTruthy()
    expect(matchRoute(route, 'POST', '/api/ai/models')).toBeTruthy()
    expect(matchRoute(route, 'get', '/api/ai/models')).toBeNull()
    expect(matchRoute(route, 'PUT', '/api/ai/models')).toBeNull()
    expect(matchRoute(route, 'GET', '/api/ai/models/')).toBeNull()
    expect(matchRoute(route, 'GET', '/api/ai/models2')).toBeNull()
    const prefix = API_ROUTES.find((r) => r.id === 'jobs.employer')
    expect(matchRoute(prefix, 'POST', '/api/jobs/employer/fetch')).toBeTruthy()
    expect(matchRoute(prefix, 'POST', '/api/jobs/employer')).toBeNull()
    expect(matchRoute(prefix, 'GET', '/api/jobs/employer/fetch')).toBeNull()
    const run = API_ROUTES.find((r) => r.id === 'discovery.run')
    expect(matchRoute(run, 'GET', '/api/runs/abc')?.[1]).toBe('abc')
    expect(matchRoute(run, 'GET', '/api/runs/a/b')).toBeNull()
    expect(matchRoute(run, 'POST', '/api/runs/abc')).toBeNull()
    const cv = API_ROUTES.find((r) => r.id === 'cv.file')
    expect(matchRoute(cv, 'PUT', '/api/cvs/abc/file')).toBeTruthy() // any method: the handler decides
    const store = API_ROUTES.find((r) => r.id === 'store.applications')
    expect(matchRoute(store, 'PATCH', '/anything')).toBeTruthy() // the store handlers decide for themselves
  })

  it('every pattern is under /api/', () => {
    for (const route of API_ROUTES) {
      for (const p of [].concat(route.path ?? route.prefix ?? [])) expect(p.startsWith('/api/'), route.id).toBe(true)
    }
  })
})
