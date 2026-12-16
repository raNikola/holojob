/**
 * /api routes: CV analysis, the uploaded CV files and the tailored resume downloads.
 *
 * Storage: the CV files go through `cv-store.js`; the tailored resume download (`cv.resume-download`, from <ROOT>/data) and the CV file stream (`cv.file`)
 * read the file system directly (inline fs).
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import fs from 'node:fs'
import path from 'node:path'
import { previewCvAnalysis, runCvAnalysis } from '../../run-cv-analyze.js'
import { MAX_CV_BYTES, cvFilePath, deleteCvFile, isCvId, saveCvFile } from '../../cv-store.js'
import { readJsonBody, readRawBody } from '../../read-body.js'
import { sendJson } from '../http.js'
import { RESUMES_ROOT } from '../paths.js'

function contentTypeFor(filePath) {
  if (filePath.endsWith('.pdf')) return 'application/pdf'
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8'
  if (filePath.endsWith('.md')) return 'text/markdown; charset=utf-8'
  return 'application/octet-stream'
}

function serveResumeFile(res, jobId, filename) {
  const safeJobId = path.basename(jobId)
  const safeName = path.basename(filename)
  const filePath = path.join(RESUMES_ROOT, safeJobId, safeName)
  if (!filePath.startsWith(RESUMES_ROOT) || !fs.existsSync(filePath)) {
    sendJson(res, 404, { error: 'File not found' })
    return
  }
  res.statusCode = 200
  res.setHeader('Content-Type', contentTypeFor(filePath))
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`)
  fs.createReadStream(filePath).pipe(res)
}

/** CV analysis: the preview and the confirmed run. */
export const cvAnalysisRoutes = [
  // CV analysis. The preview returns the redacted text a run would send and calls
  // nothing; the run sends it to the LLM provider and, like the judge, needs an
  // explicit confirmation in the body, which only the confirm dialog sends.
  {
    id: 'cv.analyze-preview',
    access: 'private',
    methods: ['POST'],
    path: '/api/ai/cv-analyze/preview',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await previewCvAnalysis(body)
        sendJson(res, result.ok ? 200 : 400, result)
      } catch (e) {
        sendJson(res, 400, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'cv.analyze',
    access: 'private',
    methods: ['POST'],
    path: '/api/ai/cv-analyze',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        if (body.confirm !== true) {
          sendJson(res, 400, { error: 'A CV analysis needs { "confirm": true }.' })
          return true
        }
        const result = await runCvAnalysis(body, { force: body.force === true })
        sendJson(res, result.ok ? 200 : 502, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]

/** Uploaded CVs (the PDF files) and the tailored resume downloads. */
export const cvFileRoutes = [
  // Uploaded CVs (data/profile/cvs). The client names a CV only by its id.
  {
    id: 'cv.upload',
    access: 'private',
    methods: ['POST'],
    path: '/api/cvs',
    async handle(req, res) {
      try {
        const saved = saveCvFile(await readRawBody(req, res, { limit: MAX_CV_BYTES, tooLarge: { error: 'File is too large. Maximum size is 10 MB.' } }))
        sendJson(res, 200, { ok: true, id: saved.id, size: saved.size })
      } catch (e) {
        sendJson(res, 400, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'cv.file',
    access: 'private',
    regex: /^\/api\/cvs\/([^/]+)(\/file)?$/,
    handle(req, res, url, match) {
      const [, id, isFile] = match
      if (!isCvId(id)) {
        sendJson(res, 400, { error: 'Invalid CV id' })
        return true
      }
      if (req.method === 'GET' && isFile) {
        const file = cvFilePath(id)
        if (!fs.existsSync(file)) {
          sendJson(res, 404, { error: 'File not found' })
          return true
        }
        const name = new URL(req.url, 'http://localhost').searchParams.get('name') || 'cv.pdf'
        const safeName = name.replace(/[^\w .()[\]-]/g, '_').slice(0, 120) || 'cv.pdf'
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/pdf')
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`)
        fs.createReadStream(file).pipe(res)
        return true
      }
      if (req.method === 'DELETE' && !isFile) {
        sendJson(res, 200, { ok: true, deleted: deleteCvFile(id) })
        return true
      }
    return false
    },
  },
  {
    id: 'cv.resume-download',
    access: 'private',
    methods: ['GET'],
    prefix: '/api/resumes/',
    handle(req, res, url) {
      const parts = url.replace('/api/resumes/', '').split('/')
      if (parts.length === 2) {
        serveResumeFile(res, parts[0], parts[1])
        return true
      }
    return false
    },
  },
]
