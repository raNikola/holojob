// Permanent guard for the /api route layout (TECH_DEBT TD-03). It drives the two public entry points (handleApiRoutes, handleApiRequest)
// with a real request guard and a real body reader, and replaces every module a route calls with a stub that writes its name to one shared
// log. A row is one route: the request, the status, and the exact calls it makes. What the rows pin, in terms of behaviour:
//   - which handler answers a (method, path), and nothing else is called;
//   - the guard comes first, then the eight settings handlers, then the chain; the nine store handlers run in a fixed order, and a route
//     that sits before them never reaches them while every later route and every miss runs all nine first;
//   - a wrong method falls through to the generic 404 (no route answers 405), a handler that declines falls through to the next one;
//   - body caps and the 415 / 403 / 413 answers.
// Routes that would read the real data/ folder before they answer (see INVENTORY_ONLY) cannot be driven here: the data guard refuses that
// read, and mocking fs is not allowed. tests/js/apiRouteTable.test.js pins those through the route table.
// The test is written to hold across the split of scripts/api-handler.js: it imports nothing but the two entry points and does not change
// when handlers move between files.
import fs from 'node:fs'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const calls = []
  const over = new Map() // stub name -> replacement implementation for one test
  const opts = {} // the options object each store handler was called with
  const state = { cvFile: '' }
  const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '')
  const OK = () => ({ ok: true, status: 200, body: { ok: true } })
  /** A stub: logs `name` (or `name:label`), then returns the override, the default (a function is called) or `{ok, status, body}`. */
  function fn(name, dflt = OK, label) {
    return (...args) => {
      calls.push(label ? `${name}:${label(...args)}` : name)
      if (name.startsWith('store:')) opts[name] = args[3]
      const o = over.get(name)
      if (o) return o(...args)
      return typeof dflt === 'function' ? dflt(...args) : dflt
    }
  }
  return { calls, over, opts, state, ROOT, fn }
})
const { fn } = h
const obj = () => ({})

vi.mock('../../scripts/run-discovery.js', () => ({ buildDiscoveryCommand: fn('discovery.buildDiscoveryCommand', () => ''), getDiscoveryStatus: fn('discovery.getDiscoveryStatus', obj) }))
vi.mock('../../scripts/run-manual-job.js', () => ({ runManualJobs: fn('manual.runManualJobs') }))
vi.mock('../../scripts/manual-job-delete.js', () => ({ deleteManualJob: fn('manual.deleteManualJob', undefined, (root) => (root === h.ROOT ? 'root-ok' : 'root-WRONG')) }))
vi.mock('../../scripts/run-kept-rescore.js', () => ({
  pruneKeptRescored: fn('kept.pruneKeptRescored'), runEmployerAccept: fn('kept.runEmployerAccept'), runKeptRescore: fn('kept.runKeptRescore'), runPastedDescription: fn('kept.runPastedDescription'),
}))
vi.mock('../../scripts/run-employer-refresh.js', () => ({ discardEmployerText: fn('employer.discardEmployerText'), proposeEmployerText: fn('employer.proposeEmployerText') }))
vi.mock('../../scripts/run-ad-fill.js', () => ({ extractAdAi: fn('adfill.extractAdAi'), fetchAd: fn('adfill.fetchAd'), previewAdAi: fn('adfill.previewAdAi') }))
vi.mock('../../scripts/run-scoring.js', () => ({ buildScoringCommand: fn('scoring.buildScoringCommand', () => ''), getScoringStatus: fn('scoring.getScoringStatus', obj), runScoring: fn('scoring.runScoring') }))
vi.mock('../../scripts/ai-draft-accept.js', () => ({ acceptCoverLetter: fn('draft.acceptCoverLetter') }))
vi.mock('../../scripts/run-tailor.js', () => ({
  buildTailorCommand: fn('tailor.buildTailorCommand', () => ''), CONFIRM_REQUIRED: { error: 'confirm_required' }, getTailorStatus: fn('tailor.getTailorStatus', obj),
  mayTailor: fn('tailor.mayTailor', () => true), previewTailor: fn('tailor.previewTailor'), runTailor: fn('tailor.runTailor'), runTailorStream: fn('tailor.runTailorStream'),
}))
vi.mock('../../scripts/run-project-scan.js', () => ({ getProjectScanStatus: fn('projects.getProjectScanStatus', obj), runProjectScan: fn('projects.runProjectScan') }))
vi.mock('../../scripts/run-job-import.js', () => ({ runJobImport: fn('import.runJobImport') }))
vi.mock('../../scripts/claude-auth.js', () => ({ checkClaudeAuth: fn('claude.checkClaudeAuth', obj), ensureClaudeLogin: fn('claude.ensureClaudeLogin', obj) }))
vi.mock('../../scripts/save-profile.js', () => ({ saveProfileToDisk: fn('profile.saveProfileToDisk', obj), PROFILE_PATH: '/nowhere/profile.json' }))
vi.mock('../../scripts/profile-backup.js', () => ({
  backupProfileForImport: fn('profile.backupProfileForImport', obj), BACKUP_ERRORS: { invalid_profile: { status: 400, error: 'invalid' } }, BackupError: class BackupError extends Error {},
}))
vi.mock('../../scripts/profile-reset.js', () => ({
  runProfileReset: fn('profile.runProfileReset', () => ({ ok: true, backup: null })), RESET_CONFIRM_WORD: 'RESET', RESET_ERRORS: { not_confirmed: { status: 409, error: 'not confirmed' } },
}))
vi.mock('../../scripts/save-intelligence.js', () => ({ saveIntelligenceToDisk: fn('intelligence.saveIntelligenceToDisk', obj), INTELLIGENCE_PATH: '/nowhere/intelligence.json' }))
vi.mock('../../scripts/run-ai.js', () => ({
  checkAiFinding: fn('ai.checkAiFinding', obj),
  runAiFeature: fn('ai.runAiFeature', undefined, (a) => a.feature),
  runAiFeatureStream: fn('ai.runAiFeatureStream', undefined, (res, a) => a.feature),
  runAiChat: fn('ai.runAiChat'), getAiStatus: fn('ai.getAiStatus', obj), getAiModels: fn('ai.getAiModels', obj),
}))
vi.mock('../../scripts/ai-gate.js', () => ({ readAiUsage: fn('gate.readAiUsage', obj) }))
vi.mock('../../scripts/run-outreach.js', () => ({
  runOutreachDiscover: fn('outreach.runOutreachDiscover'), runOutreachGenerate: fn('outreach.runOutreachGenerate'),
  getOutreachContactsFromDisk: fn('outreach.getOutreachContactsFromDisk', () => []), getOutreachStats: fn('outreach.getOutreachStats', obj),
}))
vi.mock('../../scripts/run-quality-audit.js', () => ({ getQualityStatus: fn('quality.getQualityStatus', obj), loadQualityReport: fn('quality.loadQualityReport'), runQualityAudit: fn('quality.runQualityAudit') }))
vi.mock('../../scripts/run-profile-import.js', () => ({
  FILE_LIMITS: { resume_docx: 1024 * 1024 },
  IMPORT_ERRORS: { invalid_request: { status: 400, error: 'bad' }, too_large: { status: 413, error: 'big' }, parse_failed: { status: 422, error: 'parse' }, impact_failed: { status: 422, error: 'impact' } },
  MAX_IMPORT_BODY_BYTES: 1024 * 1024,
  importImpact: fn('import.importImpact'), parseImportFile: fn('import.parseImportFile'), parseImportSource: fn('import.parseImportSource'),
}))
vi.mock('../../scripts/ai-settings-handler.js', () => ({ handleAiSettingsRequest: fn('pre:ai-settings', () => false) }))
vi.mock('../../scripts/schedules-handler.js', () => ({ handleSchedulesRequest: fn('pre:schedules', () => false) }))
vi.mock('../../scripts/secrets-handler.js', () => ({ handleSecretsRequest: fn('pre:secrets', () => false) }))
vi.mock('../../scripts/telegram/handler.js', () => ({ handleTelegramRequest: fn('pre:telegram', () => false) }))
vi.mock('../../scripts/notifications-handler.js', () => ({ handleNotificationsRequest: fn('pre:notifications', () => false) }))
vi.mock('../../scripts/sources-handler.js', () => ({ handleSourcesRequest: fn('pre:sources', () => false) }))
vi.mock('../../scripts/watchlist-handler.js', () => ({ handleWatchlistRequest: fn('pre:watchlist', () => false) }))
vi.mock('../../scripts/mutes-handler.js', () => ({ handleMutesRequest: fn('pre:mutes', () => false) }))
vi.mock('../../scripts/source-analytics-handler.js', () => ({ handleSourceAnalyticsRequest: fn('pre:source-analytics', () => false) }))
vi.mock('../../scripts/update-check.js', () => ({ handleUpdateCheckRequest: fn('pre:update-check', () => false) }))
vi.mock('../../scripts/run-cv-analyze.js', () => ({ previewCvAnalysis: fn('cv.previewCvAnalysis'), runCvAnalysis: fn('cv.runCvAnalysis') }))
vi.mock('../../scripts/cv-store.js', () => ({
  MAX_CV_BYTES: 10 * 1024 * 1024, cvFilePath: fn('cvstore.cvFilePath', () => h.state.cvFile), deleteCvFile: fn('cvstore.deleteCvFile', () => true),
  isCvId: fn('cvstore.isCvId', (id) => id !== 'bad'), saveCvFile: fn('cvstore.saveCvFile', () => ({ id: 'cv1', size: 3 })),
}))
vi.mock('../../scripts/application-store.js', () => ({ handleApplicationsRequest: fn('store:applications', () => false) }))
vi.mock('../../scripts/ai-memory-store.js', () => ({ handleAiMemoryRequest: () => false }))
// (candidate-store is stubbed: its flag read would touch the real data folder)
vi.mock('../../scripts/candidate-store.js', () => ({ handleCandidateRequest: () => false, candidateEnabled: () => false, resetCandidate: async () => ({ reset: false }), readDoc: () => null }))
vi.mock('../../scripts/job-state-store.js', () => ({ handleJobStateRequest: fn('store:job-state', () => false) }))
vi.mock('../../scripts/calibration-musts.js', () => ({ handleMustRequest: fn('store:must', () => false) }))
vi.mock('../../scripts/calibration-review.js', () => ({ handleCalibrationRequest: fn('store:calibration', () => false) }))
vi.mock('../../scripts/job-history-read.js', () => ({ handleJobHistoryRequest: fn('store:job-history', () => false), handleJobTextsRequest: fn('store:job-texts', () => false) }))
vi.mock('../../scripts/job-all-read.js', () => ({ handleJobsAllRequest: fn('store:jobs-all', () => false) }))
vi.mock('../../scripts/job-derived-read.js', () => ({ handleJobDerivedRequest: fn('store:job-derived', () => false) }))
vi.mock('../../scripts/job-list.js', () => ({ handleJobsListRequest: fn('store:jobs-list', () => false) }))
vi.mock('../../scripts/view-guard.js', () => ({
  ViewUnrecoverable: class ViewUnrecoverable extends Error {},
  ensureViewCurrent: fn('view.ensureViewCurrent', () => undefined),
  viewUnrecoverableAnswer: fn('view.viewUnrecoverableAnswer', () => ({ error: 'view_unrecoverable' })),
}))
vi.mock('../../scripts/run-history.js', () => ({ getRun: fn('history.getRun'), listRuns: fn('history.listRuns') }))
vi.mock('../../scripts/run-rescrape.js', () => ({
  RUN_ACTIVE: { error: 'run_active' },
  cancelRescrape: fn('rescrape.cancelRescrape'), incompleteCommit: fn('rescrape.incompleteCommit', () => null), isRunBusy: fn('rescrape.isRunBusy', () => false),
  rescrapeStatus: fn('rescrape.rescrapeStatus'), runHttpStatus: fn('rescrape.runHttpStatus', () => 200), startRescrape: fn('rescrape.startRescrape'),
  withRunLock: fn('rescrape.withRunLock', async (work) => ({ busy: false, value: await work() })),
}))
vi.mock('../../scripts/backup-retention.js', () => ({
  retentionPlan: fn('retention.retentionPlan', () => ({ keep: 5, kinds: [] })), writeKeep: fn('retention.writeKeep', () => 3), applyRetention: fn('retention.applyRetention', () => ({ removed: [] })),
}))
vi.mock('../../scripts/backup-handler.js', () => ({
  createBackupStream: fn('backup.createBackupStream', () => Readable.from(['zip'])),
  importBackupZip: fn('backup.importBackupZip', () => ({ ok: true, restored: 0 })),
}))

const { handleApiRoutes: rawApiRoutes, handleApiRequest } = await import('../../scripts/api-handler.js')
const { signedIn } = await import('./helpers/signedIn.js')
const handleApiRoutes = signedIn(rawApiRoutes) // a real signed-in session: the gate is not bypassed
const { ViewUnrecoverable } = await import('../../scripts/view-guard.js')

const PRE = ['pre:ai-settings', 'pre:schedules', 'pre:secrets', 'pre:notifications', 'pre:telegram', 'pre:sources', 'pre:watchlist', 'pre:mutes', 'pre:source-analytics', 'pre:update-check']
const STORES = ['store:applications', 'store:job-state', 'store:must', 'store:calibration', 'store:job-history', 'store:job-texts', 'store:jobs-all', 'store:job-derived', 'store:jobs-list']
const isChain = (name) => name.startsWith('pre:') || name.startsWith('store:')
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

class FakeRes extends Writable {
  constructor() {
    super()
    this.statusCode = 200
    this.headers = {}
    this.headersSent = false
    this.chunks = []
  }
  setHeader(name, value) { this.headers[name.toLowerCase()] = value }
  _write(chunk, enc, cb) { this.headersSent = true; this.chunks.push(Buffer.from(chunk)); cb() }
  get text() { return Buffer.concat(this.chunks).toString('utf-8') }
}

async function call(method, url, { body, raw, type = 'application/json', headers = {}, entry = handleApiRoutes, waitFinish = false } = {}) {
  h.calls.length = 0
  const bytes = raw !== undefined ? raw : body === undefined ? null : Buffer.from(JSON.stringify(body))
  const req = Object.assign(Readable.from(bytes ? [bytes] : []), { method, url, socket: { destroySoon() {} }, headers: { host: 'localhost', 'content-type': type, ...headers } })
  const res = new FakeRes()
  const handled = await entry(req, res)
  if (waitFinish) await finished(res)
  let data = null
  try { data = res.text ? JSON.parse(res.text) : null } catch { data = res.text }
  return { handled, status: res.statusCode, data, res, calls: h.calls.filter((c) => !isChain(c)), chain: h.calls.filter(isChain) }
}

let tmp
beforeEach(() => {
  h.over.clear()
  for (const key of Object.keys(h.opts)) delete h.opts[key]
  tmp = process.env.HOLOJOB_DATA_DIR // each test has its own empty data folder (tests/js/setup/realDataGuard.js)
  h.state.cvFile = path.join(tmp, 'cv.pdf')
})
afterEach(() => { vi.unstubAllEnvs() })

const GENERIC = 'API route not found'

// ---- the rows, in the order of the chain -----------------------------------------------------------------------------------------------
// m, u: method and url. body / raw / type: the request. calls: every non-chain stub the route calls, in order. after: the route sits behind
// the nine store handlers (they run first). status: default 200. demo: DEMO_MODE=1 (the route then answers from data/examples).
// setup: change a stub for this row. any: the route answers whatever the method, so no wrong-method probe. keys: the body has these keys.
const R = (m, u, calls, extra = {}) => ({ m, u, calls, ...extra })
const POST = (u, calls, extra = {}) => R('POST', u, calls, { send: {}, ...extra })
const GET = (u, calls, extra = {}) => R('GET', u, calls, extra)

const BEFORE_STORES = [
  GET('/api/config', [], { demo: true, body: { demoMode: true } }),
  GET('/api/demo/bootstrap', [], { demo: true, keys: ['profile', 'intelligence', 'jobs'] }),
  GET('/api/discovery/status', ['view.ensureViewCurrent', 'discovery.getDiscoveryStatus', 'discovery.buildDiscoveryCommand']),
  GET('/api/discovery/jobs', ['view.ensureViewCurrent', 'view.viewUnrecoverableAnswer'], {
    status: 503, body: { error: 'view_unrecoverable' }, setup: () => h.over.set('view.ensureViewCurrent', () => { throw new ViewUnrecoverable('behind') }),
  }),
  POST('/api/rescrape', ['rescrape.startRescrape']),
  GET('/api/runs', ['history.listRuns']),
  GET('/api/runs/abc', ['history.getRun']),
  POST('/api/rescrape/cancel', ['rescrape.cancelRescrape']),
  GET('/api/rescrape/status', ['rescrape.rescrapeStatus']),
  GET('/api/scoring/status', ['scoring.getScoringStatus', 'scoring.buildScoringCommand']),
  GET('/api/scoring/jobs', [], { demo: true }),
  POST('/api/scoring/run', ['scoring.runScoring', 'rescrape.runHttpStatus']),
  GET('/api/tailor/status', ['tailor.getTailorStatus', 'tailor.buildTailorCommand']),
  POST('/api/tailor/preview', ['tailor.previewTailor']),
  POST('/api/tailor/stream', ['tailor.mayTailor', 'tailor.runTailorStream'], { send: { confirm: true } }),
  POST('/api/tailor/stream', ['tailor.mayTailor'], { status: 409, body: { error: 'confirm_required' }, setup: () => h.over.set('tailor.mayTailor', () => false), tag: 'unconfirmed', noWrong: true }),
  POST('/api/tailor/run', ['tailor.mayTailor', 'tailor.runTailor'], { send: { confirm: true } }),
  POST('/api/tailor/run', ['tailor.mayTailor'], { status: 409, body: { error: 'confirm_required' }, setup: () => h.over.set('tailor.mayTailor', () => false), tag: 'unconfirmed', noWrong: true }),
  POST('/api/jobs/ad/fetch', ['adfill.fetchAd'], { send: { url: 'https://example.test/job' } }),
  POST('/api/jobs/ad/ai-preview', ['adfill.previewAdAi']),
  POST('/api/jobs/ad/ai-extract', ['adfill.extractAdAi']),
  POST('/api/jobs/manual/score', ['manual.runManualJobs'], { send: { job: {} } }),
  POST('/api/jobs/manual/check', ['manual.runManualJobs'], { send: { job: {} } }),
  POST('/api/jobs/manual/sync', ['manual.runManualJobs'], { send: { jobs: [] } }),
  POST('/api/jobs/manual/delete', ['manual.deleteManualJob:root-ok']),
  POST('/api/jobs/description/paste', ['kept.runPastedDescription']),
  POST('/api/jobs/employer/fetch', ['employer.proposeEmployerText']),
  POST('/api/jobs/employer/accept', ['kept.runEmployerAccept']),
  POST('/api/jobs/employer/discard', ['employer.discardEmployerText']),
  POST('/api/jobs/employer/anything-else', [], { status: 404, body: { ok: false, error: 'not_found' } }),
  POST('/api/jobs/kept/rescore', ['kept.runKeptRescore']),
  POST('/api/jobs/kept/sync', ['kept.pruneKeptRescored']),
  POST('/api/jobs/import-url', ['rescrape.isRunBusy', 'import.runJobImport'], { send: { url: 'https://example.test/job' } }),
  POST('/api/jobs/import-url', ['rescrape.isRunBusy'], { status: 409, body: { error: 'run_active' }, setup: () => h.over.set('rescrape.isRunBusy', () => true), tag: 'busy', noWrong: true }),
  POST('/api/projects/scan', ['projects.runProjectScan']),
  GET('/api/projects/status', ['projects.getProjectScanStatus']),
  GET('/api/intelligence/candidate', [], { demo: true }),
  GET('/api/claude/status', ['claude.checkClaudeAuth']),
  POST('/api/claude/login', ['claude.ensureClaudeLogin']),
  POST('/api/ai/cv-analyze/preview', ['cv.previewCvAnalysis']),
  POST('/api/ai/cv-analyze', ['cv.runCvAnalysis'], { send: { confirm: true } }),
  POST('/api/ai/cv-analyze', [], { status: 400, tag: 'unconfirmed', noWrong: true }),
]

const AFTER_STORES = [
  R('POST', '/api/cvs', ['cvstore.saveCvFile'], { raw: Buffer.from('%PDF-1'), type: 'application/pdf', keys: ['ok', 'id', 'size'] }),
  GET('/api/cvs/abc/file', ['cvstore.isCvId', 'cvstore.cvFilePath'], { tag: 'file', noWrong: true, waitFinish: true, file: true }),
  GET('/api/cvs/abc/file', ['cvstore.isCvId', 'cvstore.cvFilePath'], { status: 404, body: { error: 'File not found' }, tag: 'missing file', noWrong: true }),
  R('DELETE', '/api/cvs/abc', ['cvstore.isCvId', 'cvstore.deleteCvFile'], { body: { ok: true, deleted: true }, noWrong: true }),
  GET('/api/cvs/bad', ['cvstore.isCvId'], { status: 400, body: { error: 'Invalid CV id' }, tag: 'any method, bad id', noWrong: true }),
  R('PUT', '/api/cvs/bad/file', ['cvstore.isCvId'], { status: 400, body: { error: 'Invalid CV id' }, tag: 'any method, bad id', noWrong: true }),
  GET('/api/cvs/abc', ['cvstore.isCvId'], { status: 404, generic: true, tag: 'declines: GET without /file', noWrong: true }),
  R('DELETE', '/api/cvs/abc/file', ['cvstore.isCvId'], { status: 404, generic: true, tag: 'declines: DELETE with /file', noWrong: true }),
  GET('/api/resumes/only-one-part', [], { status: 404, generic: true, tag: 'declines: not two parts', noWrong: true }),
  GET('/api/resumes/a/b/c', [], { status: 404, generic: true, tag: 'declines: three parts', noWrong: true }),
  POST('/api/profile/import/parse', ['import.parseImportSource'], { send: { source: 'paste', text: 'x' } }),
  R('POST', '/api/profile/import/parse-docx', ['import.parseImportFile'], { raw: Buffer.from('PK'), type: DOCX }),
  POST('/api/profile/import/impact', ['import.importImpact'], { send: { before: {}, after: {} } }),
  POST('/api/profile/save', ['profile.saveProfileToDisk'], { send: { profile: {} } }),
  POST('/api/profile/backup', ['profile.backupProfileForImport'], { send: { profile: {} } }),
  POST('/api/profile/reset', ['profile.runProfileReset'], { send: { confirm: 'RESET' } }),
  POST('/api/profile/reset', [], { status: 409, tag: 'unconfirmed', noWrong: true }),
  POST('/api/intelligence/save', ['intelligence.saveIntelligenceToDisk'], { send: { intelligence: {} } }),
  R('GET', '/api/backups/retention', ['retention.retentionPlan'], {}),
  R('PUT', '/api/backups/retention', ['retention.writeKeep', 'retention.retentionPlan'], { send: { keep: 3 } }),
  POST('/api/backups/retention/apply', ['retention.applyRetention'], { send: { confirm: true, previewSha: 'x' } }),
  POST('/api/backup/export', ['rescrape.withRunLock', 'rescrape.incompleteCommit', 'view.ensureViewCurrent', 'backup.createBackupStream'], { zip: true }),
  POST('/api/backup/export', ['rescrape.withRunLock', 'rescrape.incompleteCommit'], {
    status: 409, body: { ok: false, error: 'commit_incomplete' }, tag: 'unfinished save', noWrong: true,
    setup: () => h.over.set('rescrape.incompleteCommit', () => ({ unreadable: true })),
  }),
  POST('/api/backup/export', ['rescrape.withRunLock'], { status: 409, body: { error: 'run_active' }, tag: 'busy', noWrong: true, setup: () => h.over.set('rescrape.withRunLock', async () => ({ busy: true })) }),
  POST('/api/backup/export', ['rescrape.withRunLock'], {
    status: 503, body: { error: 'lock_unknown' }, tag: 'lock unknown', noWrong: true,
    setup: () => h.over.set('rescrape.withRunLock', async () => { throw Object.assign(new Error('x'), { lockUnknown: true }) }),
  }),
  R('POST', '/api/backup/import', ['rescrape.withRunLock', 'backup.importBackupZip'], { raw: Buffer.from('PKzip'), type: 'application/zip', body: { ok: true, restored: 0 } }),
  R('POST', '/api/backup/import', [], { raw: Buffer.alloc(0), type: 'application/zip', status: 400, body: { error: 'Empty backup file' }, tag: 'empty', noWrong: true }),
  R('POST', '/api/backup/import', ['rescrape.withRunLock'], {
    raw: Buffer.from('PKzip'), type: 'application/zip', status: 409, body: { error: 'run_active' }, tag: 'busy', noWrong: true, setup: () => h.over.set('rescrape.withRunLock', async () => ({ busy: true })),
  }),
  POST('/api/ai/cover-letter/accept', ['draft.acceptCoverLetter'], { send: { jobId: 'j1', confirm: true } }),
  GET('/api/ai/usage', ['gate.readAiUsage']),
  GET('/api/ai/status', ['ai.getAiStatus']),
  R('GET', '/api/ai/models', ['ai.getAiModels'], { tag: 'GET' }),
  R('POST', '/api/ai/models', ['ai.getAiModels'], { send: {}, tag: 'POST' }),
  POST('/api/ai/findings/check', ['ai.checkAiFinding'], { send: { feature: 'jobAnalysis', context: {} } }),
  POST('/api/ai/chat', ['ai.runAiChat'], { send: { message: 'hi' } }),
  ...Object.entries({
    '/api/ai/job-analysis': 'jobAnalysis', '/api/ai/resume-enhance': 'resumeEnhancement', '/api/ai/cover-letter': 'coverLetter', '/api/ai/interview-prep': 'interviewPrep',
    '/api/ai/outreach': 'outreach', '/api/ai/company-intelligence': 'companyIntelligence', '/api/ai/career-strategy': 'careerStrategy', '/api/ai/skill-gap': 'skillGap',
    '/api/ai/application-strategy': 'applicationStrategy',
  }).map(([url, feature]) => POST(url, [`ai.runAiFeature:${feature}`], { send: { context: {} } })),
  POST('/api/ai/job-analysis', ['ai.runAiFeature:custom'], { send: { feature: 'custom' }, tag: 'the body names the feature', noWrong: true }),
  POST('/api/ai/skill-gap', ['ai.runAiFeatureStream:skillGap'], { send: { stream: true }, tag: 'stream', noWrong: true }),
  POST('/api/outreach/discover', ['outreach.runOutreachDiscover'], { send: { job: {} } }),
  POST('/api/outreach/discover', [], { status: 400, send: { deep: true }, tag: 'deep without the risk flag', noWrong: true }),
  POST('/api/outreach/generate', ['outreach.runOutreachGenerate']),
  GET('/api/outreach/contacts', ['outreach.getOutreachContactsFromDisk'], { body: { contacts: [] } }),
  GET('/api/outreach/stats', ['outreach.getOutreachStats']),
  GET('/api/quality/status', ['quality.getQualityStatus']),
  GET('/api/quality/report', ['quality.loadQualityReport']),
  POST('/api/quality/run', ['quality.runQualityAudit']),
  GET('/api/interviews/job1/other.json', [], { status: 404, generic: true, tag: 'declines: not interview_prep.json', noWrong: true }),
  GET('/api/interviews/job1', [], { status: 404, generic: true, tag: 'declines: one part', noWrong: true }),
]

// Routes that read the real data/ folder before they answer, so a request would reach the refused read: pinned by apiRouteTable.test.js.
//   GET /api/projects/intelligence, GET /api/pipeline/health, GET /api/resumes/<job>/<file>, GET /api/interviews/<job>/interview_prep.json
// (and /api/demo/bootstrap, /api/scoring/jobs, /api/intelligence/candidate outside demo mode: the rows above run them in demo mode,
// which reads data/examples only).

function check(row, r) {
  expect(r.status, `${row.m} ${row.u} ${row.tag ?? ''}`).toBe(row.status ?? 200)
  expect(r.calls).toEqual(row.calls)
  if (row.generic) expect(r.data).toEqual({ error: GENERIC })
  else if (!row.zip && !row.file) expect(r.data?.error).not.toBe(GENERIC)
  if (row.body) expect(r.data).toMatchObject(row.body)
  if (row.keys) expect(Object.keys(r.data)).toEqual(expect.arrayContaining(row.keys))
}

function run(row, { demo = row.demo } = {}) {
  vi.stubEnv('DEMO_MODE', demo ? '1' : '')
  row.setup?.()
  if (row.file) fs.writeFileSync(h.state.cvFile, '%PDF-1')
  return call(row.m, row.u, { body: row.send, raw: row.raw, type: row.type, waitFinish: row.waitFinish })
}

const label = (row) => `${row.m} ${row.u}${row.tag ? ` (${row.tag})` : ''}`

describe('routes before the store handlers', () => {
  for (const row of BEFORE_STORES) {
    it(label(row), async () => {
      const r = await run(row)
      check(row, r)
      expect(r.chain).toEqual(PRE) // the eight settings handlers ran first, the nine store handlers never
    })
    if (!row.noWrong) {
      it(`${label(row)}: another method is the generic 404, after every handler`, async () => {
        const r = await call('PATCH', row.u, { body: {} })
        expect(r.status).toBe(404)
        expect(r.data).toEqual({ error: GENERIC })
        expect(r.calls).toEqual([])
        expect(r.chain).toEqual([...PRE, ...STORES])
      })
    }
  }
})

describe('routes after the store handlers', () => {
  for (const row of AFTER_STORES) {
    it(label(row), async () => {
      const r = await run(row)
      if (row.zip) expect(r.res.headers['content-type']).toBe('application/zip')
      if (row.file) {
        expect(r.res.headers['content-type']).toBe('application/pdf')
        expect(r.res.headers['content-disposition']).toContain('cv.pdf')
      }
      check(row, r)
      expect(r.chain).toEqual([...PRE, ...STORES]) // all nine ran, in this order, before the route
    })
    if (!row.noWrong) {
      it(`${label(row)}: another method is the generic 404, after every handler`, async () => {
        const r = await call('PATCH', row.u, { body: {} })
        expect(r.status).toBe(404)
        expect(r.data).toEqual({ error: GENERIC })
        expect(r.calls).toEqual([])
        expect(r.chain).toEqual([...PRE, ...STORES])
      })
    }
  }
})

describe('the chain itself', () => {
  it('an unknown /api path runs the eight, then the nine, in order, and answers the generic 404', async () => {
    const r = await call('GET', '/api/does-not-exist')
    expect(r.status).toBe(404)
    expect(r.data).toEqual({ error: GENERIC })
    expect(r.chain).toEqual([...PRE, ...STORES])
    expect(r.calls).toEqual([])
  })

  it('a URL outside /api is not handled by anyone', async () => {
    const r = await call('GET', '/index.html')
    expect(r.handled).toBe(false)
    expect(r.calls).toEqual([])
    expect(r.res.headersSent).toBe(false)
  })

  it('handleApiRequest on its own: not /api is false, an unknown route is the generic 404 and true', async () => {
    expect((await call('GET', '/other', { entry: handleApiRequest })).handled).toBe(false)
    const r = await call('GET', '/api/nothing', { entry: handleApiRequest })
    expect(r.handled).toBe(true)
    expect(r.status).toBe(404)
    expect(r.chain).toEqual(STORES) // the eight belong to handleApiRoutes, not to the chain
  })

  it('a settings handler that answers ends the request: nothing after it runs', async () => {
    h.over.set('pre:secrets', () => true)
    const r = await call('POST', '/api/rescrape', { body: {} })
    expect(r.handled).toBe(true)
    expect(r.chain).toEqual(['pre:ai-settings', 'pre:schedules', 'pre:secrets'])
    expect(r.calls).toEqual([])
  })

  it('a store handler that answers ends the request: the routes behind it never run', async () => {
    h.over.set('store:job-state', () => true)
    h.state.cvFile = path.join(tmp, 'cv.pdf')
    const r = await call('POST', '/api/cvs', { raw: Buffer.from('%PDF-1'), type: 'application/pdf' })
    expect(r.handled).toBe(true)
    expect(r.chain).toEqual([...PRE, 'store:applications', 'store:job-state'])
    expect(r.calls).toEqual([])
  })

  it('every store handler gets the repo root; the list handler a demo-mode reader, the texts handler the body reader', async () => {
    await call('GET', '/api/does-not-exist')
    for (const name of STORES) expect(h.opts[name]?.root, name).toBe(h.ROOT)
    expect(typeof h.opts['store:jobs-list'].demoMode).toBe('function')
    expect(h.opts['store:jobs-list'].demoMode()).toBe(false)
    expect(typeof h.opts['store:job-texts'].readBody).toBe('function')
  })
})

describe('the request guard and the body readers come first and keep their answers', () => {
  it('a wrong content type is 415 before any handler runs', async () => {
    const r = await call('POST', '/api/rescrape', { body: {}, type: 'text/plain' })
    expect(r.status).toBe(415)
    expect(r.chain).toEqual([])
    expect(r.calls).toEqual([])
  })

  it('a foreign origin is 403 before any handler runs', async () => {
    const r = await call('POST', '/api/rescrape', { body: {}, headers: { origin: 'http://evil.example' } })
    expect(r.status).toBe(403)
    expect(r.chain).toEqual([])
    expect(r.calls).toEqual([])
  })

  it('the binary uploads need their own content type', async () => {
    expect((await call('POST', '/api/cvs', { raw: Buffer.from('x'), type: 'application/json' })).status).toBe(415)
    expect((await call('POST', '/api/backup/import', { raw: Buffer.from('x'), type: 'application/json' })).status).toBe(415)
    expect((await call('POST', '/api/profile/import/parse-docx', { raw: Buffer.from('x'), type: 'application/json' })).status).toBe(415)
  })

  it('a JSON body over 1 MB is 413 and the handler is not called', async () => {
    const r = await call('POST', '/api/rescrape', { raw: Buffer.from(JSON.stringify({ pad: 'a'.repeat(1024 * 1024) })) })
    expect(r.status).toBe(413)
    expect(r.calls).toEqual([])
  })

  const BIG = Buffer.from(JSON.stringify({ jobs: [], keptIds: [], profile: {}, pad: 'a'.repeat(1.5 * 1024 * 1024) }))
  it.each([
    ['/api/jobs/manual/sync', 'manual.runManualJobs'],
    ['/api/jobs/kept/sync', 'kept.pruneKeptRescored'],
    ['/api/profile/backup', 'profile.backupProfileForImport'],
    ['/api/profile/import/impact', 'import.importImpact'],
    ['/api/backup/export', 'rescrape.withRunLock'],
  ])('%s takes the large body cap (1.5 MB passes)', async (url, hit) => {
    const r = await call('POST', url, { raw: BIG })
    expect(r.status).not.toBe(413)
    expect(r.calls).toContain(hit)
  })

  it('a body of 1.5 MB is 413 on routes with the small cap', async () => {
    for (const url of ['/api/jobs/manual/score', '/api/jobs/kept/rescore', '/api/profile/save', '/api/jobs/import-url']) {
      expect((await call('POST', url, { raw: BIG })).status, url).toBe(413)
    }
  })
})
