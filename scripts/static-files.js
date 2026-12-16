/**
 * The static side of the production server (docs/plans/auth.md 12.2 item 4): what may be served outside /api. Only regular files inside `dist/` (the built app: no private data is built into it);
 * nothing else on the disk can be reached through a URL, whatever its spelling. Private files (CVs, resumes, documents, exports) are all under /api, behind the gate.
 */
import fs from 'node:fs'
import path from 'node:path'

export const MIME = {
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

/** Headers for the app shell and its files. The login page must not be framed (clickjacking). */
export const STATIC_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
})

/** The absolute path of a file that may be served for this URL path, or null. `dist` must be absolute. */
export function resolveStatic(dist, urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(String(urlPath))
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const parts = decoded.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.some((part) => part === '..' || part.startsWith('.'))) return null // no traversal, no dotfiles
  const file = path.join(dist, ...parts)
  const relative = path.relative(dist, file)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  try {
    const real = fs.realpathSync(file)
    const realDist = fs.realpathSync(dist)
    if (!real.startsWith(realDist + path.sep)) return null // a symlink that leaves dist
    return fs.statSync(real).isFile() ? real : null
  } catch {
    return null
  }
}
