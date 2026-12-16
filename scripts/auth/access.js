/**
 * Which /api requests need no session (docs/plans/auth.md 4.6). The list is exact, method AND path: no prefix, no pattern, no trailing slash, no case folding, so every odd
 * spelling of a path is simply not on it and is denied. Anything not here needs a live session. Changing this list is a visible diff, and tests/js/auth/routeAccess.test.js pins it.
 *
 * Marks: every entry of API_ROUTES and SETTINGS_HANDLERS carries `access: 'public' | 'private'`; the test fails for an unmarked entry and for a mark that disagrees with this list.
 */
export const PUBLIC_ROUTES = Object.freeze([
  'GET /api/health',
  'GET /api/auth/status',
  'POST /api/auth/login',
  'POST /api/auth/logout',
])

const PUBLIC = new Set(PUBLIC_ROUTES)

/** `method` and `url` without the query string. */
export const isPublicRoute = (method, url) => PUBLIC.has(`${method} ${url}`)
