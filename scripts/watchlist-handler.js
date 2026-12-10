/**
 * Company watchlist routes (owner brief 2026-12-02). The rules live in python/job_discovery/watchlist.py (the store data/config/watchlist.json, the
 * key, the verification of boards and LinkedIn ids); this file only carries JSON to it, as sources-handler.js does.
 *
 *   GET  /api/watchlist           -> { ok, companies: [{ key, name, names, addedAt, resolvedAt, linkedin, boards }], limit }
 *   POST /api/watchlist/add       { name }  -> follow a company (no network call)
 *   POST /api/watchlist/remove    { key }
 *   POST /api/watchlist/resolve   { key }   -> look up the LinkedIn company id and the ATS boards (public requests: the company's name, nothing else)
 *
 *   POST /api/watchlist/add-links { text }  -> watch the companies behind several pasted board links (each board is asked once; every link's outcome is reported)
 *   GET  /api/watchlist/packs               -> the starter-pack segments (no network)
 *   POST /api/watchlist/import-pack { segments: [id] } -> watch the pinned boards of those segments that answer with a posting
 *   POST /api/watchlist/reprobe   { key }   -> ask the company's stored boards again (one public request per board; no LinkedIn request, no AI call) and record their health
 *
 * Answers: 200 done, 400 invalid, 500 the store could not be run. Resolving is a button, never a background loop: LinkedIn answers 429 quickly.
 */

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskErrorField } from './secret-mask.js'
import { readJsonObject } from './read-body.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VENV_PYTHON = process.platform === 'win32' ? path.join(ROOT, '.venv/Scripts/python.exe') : path.join(ROOT, '.venv/bin/python')
const CLI = path.join(ROOT, 'python/job_discovery/watchlist.py')
const MAX_BODY = 16 * 1024 // a paste of up to 40 board links
const RESOLVE_TIMEOUT_MS = 300_000 // a starter-pack import asks about a hundred boards, one request each

function runWatchlistCli(command, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(VENV_PYTHON, [CLI, command], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    const timer = setTimeout(() => child.kill('SIGKILL'), RESOLVE_TIMEOUT_MS)
    const out = []
    const err = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      try {
        resolve(JSON.parse(Buffer.concat(out).toString('utf-8').trim().split('\n').pop()))
      } catch {
        reject(new Error(`Watchlist exited ${code}: ${Buffer.concat(err).toString('utf-8').slice(0, 300)}`))
      }
    })
    child.stdin.end(input ? JSON.stringify(input) : '')
  })
}

let runner = runWatchlistCli

/** Tests replace the CLI runner; pass nothing to restore it. */
export function setWatchlistRunner(fn) {
  runner = fn || runWatchlistCli
}

function send(res, status, data) {
  if (res.writableEnded) return // read-body.js has already answered 413
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(maskErrorField(data)))
}

const ROUTES = {
  '/api/watchlist': ['GET'],
  '/api/watchlist/add': ['POST'],
  '/api/watchlist/remove': ['POST'],
  '/api/watchlist/resolve': ['POST'],
  '/api/watchlist/reprobe': ['POST'],
  '/api/watchlist/add-links': ['POST'],
  '/api/watchlist/packs': ['GET'],
  '/api/watchlist/import-pack': ['POST'],
}

// The only field of the body each command takes; the store validates it.
const INPUTS = {
  add: (b) => ({ name: b.name }),
  'add-links': (b) => ({ text: b.text }),
  'import-pack': (b) => ({ segments: b.segments }),
}

/** Returns true when it answered the request. */
export async function handleWatchlistRequest(req, res) {
  const url = req.url?.split('?')[0] ?? ''
  const allowed = ROUTES[url]
  if (!allowed) return false
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.join(', '))
    send(res, 405, { error: `Use ${allowed.join(' or ')}` })
    return true
  }
  try {
    if (req.method === 'GET') {
      send(res, 200, await runner(url.endsWith('/packs') ? 'packs' : 'get', null))
      return true
    }
    let body
    try {
      body = await readJsonObject(req, res, { limit: MAX_BODY })
    } catch (e) {
      send(res, 400, { error: e.message })
      return true
    }
    // Only the field each command needs goes on; the store validates it.
    const command = url.split('/').pop()
    const input = (INPUTS[command] || ((b) => ({ key: b.key })))(body)
    const result = await runner(command, input)
    send(res, result?.ok ? 200 : 400, result)
  } catch (e) {
    send(res, 500, { error: e.message })
  }
  return true
}
