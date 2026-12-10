/**
 * Muted-company routes (owner brief 2026-12-10). The rules and the store (data/config/company-mutes.json) are python/job_discovery/company_mutes.py; this file only carries
 * JSON to it, as watchlist-handler.js does.
 *
 *   GET  /api/mutes             -> { ok, muted: [{ key, name, mutedAt }], limit }
 *   POST /api/mutes/mute        { name }  -> mute a company (its unprotected ads leave Active and the paid steps; no ad's status changes)
 *   POST /api/mutes/unmute      { key }   -> restore it (nothing was removed, so everything comes back)
 *
 * Answers: 200 done, 400 invalid, 500 the store could not be run. No network and no model call.
 */

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskErrorField } from './secret-mask.js'
import { readJsonObject } from './read-body.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VENV_PYTHON = process.platform === 'win32' ? path.join(ROOT, '.venv/Scripts/python.exe') : path.join(ROOT, '.venv/bin/python')
const CLI = path.join(ROOT, 'python/job_discovery/company_mutes.py')
const MAX_BODY = 4 * 1024
const TIMEOUT_MS = 20_000

function runMutesCli(command, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(VENV_PYTHON, [CLI, command], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS)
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
        reject(new Error(`Mutes exited ${code}: ${Buffer.concat(err).toString('utf-8').slice(0, 300)}`))
      }
    })
    child.stdin.end(input ? JSON.stringify(input) : '')
  })
}

let runner = runMutesCli

/** Tests replace the CLI runner; pass nothing to restore it. */
export function setMutesRunner(fn) {
  runner = fn || runMutesCli
}

function send(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(maskErrorField(data)))
}

const ROUTES = {
  '/api/mutes': ['GET'],
  '/api/mutes/mute': ['POST'],
  '/api/mutes/unmute': ['POST'],
}

/** Returns true when it answered the request. */
export async function handleMutesRequest(req, res) {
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
      send(res, 200, await runner('get', null))
      return true
    }
    let body
    try {
      body = await readJsonObject(req, res, { limit: MAX_BODY })
    } catch (e) {
      send(res, 400, { error: e.message })
      return true
    }
    const command = url.split('/').pop()
    const result = await runner(command, command === 'mute' ? { name: body.name } : { key: body.key })
    send(res, result?.ok ? 200 : 400, result)
  } catch (e) {
    send(res, 500, { error: e.message })
  }
  return true
}
