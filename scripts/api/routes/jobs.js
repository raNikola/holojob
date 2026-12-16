/**
 * /api routes: Ads: Fill from ad, hand-entered jobs, pasted descriptions, employer refresh, kept ads and import by address.
 * No storage access of its own: every route calls a run module (`run-*.js`, `manual-job-delete.js`).
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { runManualJobs } from '../../run-manual-job.js'
import { deleteManualJob } from '../../manual-job-delete.js'
import { pruneKeptRescored, runEmployerAccept, runKeptRescore, runPastedDescription } from '../../run-kept-rescore.js'
import { discardEmployerText, proposeEmployerText } from '../../run-employer-refresh.js'
import { extractAdAi, fetchAd, previewAdAi } from '../../run-ad-fill.js'
import { runJobImport } from '../../run-job-import.js'
import { RUN_ACTIVE, isRunBusy } from '../../run-rescrape.js'
import { MAX_LARGE_BODY_BYTES, readJsonBody } from '../../read-body.js'
import { sendJson } from '../http.js'
import { ROOT } from '../paths.js'

/** Ads: Fill from ad, hand-entered jobs, pasted descriptions, employer refresh, kept ads, import by address. */
export const jobRoutes = [
  // Fill from ad (Add job): the server reads one job page. No model, no candidate data; the body is the address only.
  {
    id: 'jobs.ad-fetch',
    access: 'private',
    methods: ['POST'],
    path: '/api/jobs/ad/fetch',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await fetchAd(body.url)
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad_url', message: 'Could not read this page, paste the text manually.' })
      }
      return true
    },
  },
  // Fill from ad, step 2 (AI): `preview` returns exactly what would be sent and calls no model; `extract` is the only path that
  // sends the (redacted) page text to Claude Code and needs `"confirm": true`. Both take a token and field names, nothing else.
  {
    id: 'jobs.ad-ai',
    access: 'private',
    methods: ['POST'],
    path: ['/api/jobs/ad/ai-preview', '/api/jobs/ad/ai-extract'],
    async handle(req, res, url) {
      try {
        const body = await readJsonBody(req, res)
        const result = url.endsWith('/ai-preview') ? await previewAdAi(body) : await extractAdAi(body)
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid', message: 'The request was not understood.' })
      }
      return true
    },
  },
  // Hand-entered jobs (Add job): `score` stores and scores one, `check` only looks for a clash (a job without text), `sync` only stores the browser's manual jobs so the
  // next scoring run has them. Local scoring; no model, no network.
  {
    id: 'jobs.manual',
    access: 'private',
    methods: ['POST'],
    path: ['/api/jobs/manual/score', '/api/jobs/manual/check', '/api/jobs/manual/sync'],
    async handle(req, res, url) {
      try {
        const body = await readJsonBody(req, res, url.endsWith('/sync') ? { limit: MAX_LARGE_BODY_BYTES } : undefined)
        const single = !url.endsWith('/sync')
        const mode = url.endsWith('/score') ? 'score' : url.endsWith('/check') ? 'check' : 'store'
        const result = await runManualJobs(single ? (body.job ? [body.job] : []) : body.jobs, { mode })
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid', field: 'json' })
      }
      return true
    },
  },
  // Delete a hand-entered job: refused when the application store names it (voided ones included), or when it is not hand-entered.
  {
    id: 'jobs.manual-delete',
    access: 'private',
    methods: ['POST'],
    path: '/api/jobs/manual/delete',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await deleteManualJob(ROOT, body)
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid', field: 'json' })
      }
      return true
    },
  },
  // Ad text pasted for a discovered ad whose description was empty or thin (package 12): stored on the server, the ad re-scored with it (local, no model).
  {
    id: 'jobs.description-paste',
    access: 'private',
    methods: ['POST'],
    path: '/api/jobs/description/paste',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await runPastedDescription(body.jobId, body.text)
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid', field: 'json' })
      }
      return true
    },
  },
  // Refresh from the employer's page (package 13): `fetch` stores a proposal and answers the diff, `accept` makes it the ad's text and re-scores locally, `discard` drops it.
  {
    id: 'jobs.employer',
    access: 'private',
    methods: ['POST'],
    prefix: '/api/jobs/employer/',
    async handle(req, res, url) {
      try {
        const body = await readJsonBody(req, res)
        const action = url.slice('/api/jobs/employer/'.length)
        const result =
          action === 'fetch' ? await proposeEmployerText(body.jobId, body.url)
          : action === 'accept' ? await runEmployerAccept(body.jobId)
          : action === 'discard' ? await discardEmployerText(body.jobId)
          : null
        if (result) sendJson(res, result.status, result.body)
        else sendJson(res, 404, { ok: false, error: 'not_found' })
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid', field: 'json' })
      }
      return true
    },
  },
  // Kept ads: `rescore` scores one by hand (local, no model); `sync` sends the ids the browser keeps so the set of re-scored ids forgets the rest.
  {
    id: 'jobs.kept',
    access: 'private',
    methods: ['POST'],
    path: ['/api/jobs/kept/rescore', '/api/jobs/kept/sync'],
    async handle(req, res, url) {
      try {
        const body = await readJsonBody(req, res, url.endsWith('/sync') ? { limit: MAX_LARGE_BODY_BYTES } : undefined)
        const result = url.endsWith('/sync') ? await pruneKeptRescored(body.keptIds) : await runKeptRescore(body.jobId)
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid', field: 'json' })
      }
      return true
    },
  },
  {
    id: 'jobs.import-url',
    access: 'private',
    methods: ['POST'],
    path: '/api/jobs/import-url',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        if (await isRunBusy()) {
          sendJson(res, 409, RUN_ACTIVE)
          return true
        }
        const result = await runJobImport({
          urls: body.urls || (body.url ? [body.url] : []),
          tailor: Boolean(body.tailor),
          profile: body.profile,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
