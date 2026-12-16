/**
 * Production local server: serves built SPA + /api pipeline routes.
 */

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleApiRoutes } from './api-handler.js'
import { installLogMasking } from './secret-mask.js'
import { ensureClaudeLogin } from './claude-auth.js'
import { reconcileOnStart } from './run-rescrape.js'
import { syncProjections } from './candidate-store.js'
import { scheduleService } from './schedule-service.js'
import { allowedOriginsFromEnv } from './request-guard.js'

installLogMasking()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const PORT = Number(process.env.PORT) || 5173

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mjs': 'text/javascript',
}

function serveStatic(res, filePath) {
  const ext = path.extname(filePath)
  const mime = MIME[ext] || 'application/octet-stream'
  res.statusCode = 200
  res.setHeader('Content-Type', mime)
  fs.createReadStream(filePath).pipe(res)
}

function resolveStatic(urlPath) {
  const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '')
  const filePath = path.join(DIST, safePath)
  if (!filePath.startsWith(DIST)) return null
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    return filePath
  }
  return null
}

const server = http.createServer(async (req, res) => {
  const url = req.url?.split('?')[0] ?? '/'

  if (url.startsWith('/api/')) {
    await handleApiRoutes(req, res)
    return
  }

  const staticFile = resolveStatic(url === '/' ? '/index.html' : url)
  if (staticFile) {
    serveStatic(res, staticFile)
    return
  }

  const indexPath = path.join(DIST, 'index.html')
  if (fs.existsSync(indexPath)) {
    serveStatic(res, indexPath)
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'text/plain')
  res.end('Not found. Run npm run build first.')
})

// The reverse proxy (Caddy) keeps its connections to this server idle for up to two minutes. Node's own idle limit is 5 s, and a list request holds the event loop for
// seconds, so a socket Node had already decided to close could be handed a request: the proxy saw "EOF" and answered 502 (the list route, 2026-12-10). The idle limit
// is longer than the proxy's, and the header limit longer than that.
server.keepAliveTimeout = 125_000
server.headersTimeout = 130_000

ensureClaudeLogin().then((status) => {
  if (!status.installed) {
    console.warn(`⚠ Claude Code: ${status.reason}`)
  } else if (!status.loggedIn) {
    console.warn(`⚠ Claude Code: ${status.reason}. AI generation falls back to rule-based.`)
  } else {
    console.log('✓ Claude Code logged in — AI generation active')
  }
})

try {
  syncProjections(ROOT) // the JSON files of the profile and the intelligence equal the database (a write that died between commit and file, an old file put back)
} catch (e) {
  console.warn(`⚠ The profile files could not be checked against the database: ${String(e.message).slice(0, 160)}`)
}
reconcileOnStart() // a run that died with the last server becomes interrupted; none is resumed
try {
  scheduleService.start() // the scheduled runs: one timer in this process, nothing is made up for the time the server was down
} catch (e) {
  console.warn(`⚠ The scheduler did not start: ${String(e.message).slice(0, 200)}`) // the app still serves; scheduled runs do not run until a restart
}

server.listen(PORT, () => {
  console.log(`Holojob running at http://localhost:${PORT}`)
  if (!allowedOriginsFromEnv().length) {
    console.warn('⚠ HOLOJOB_ALLOWED_ORIGINS is not set: the request guard does not check the Host header (no DNS-rebinding protection)')
  }
})
