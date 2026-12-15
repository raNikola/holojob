/**
 * How an /api request finds its route. A route is { id, methods?, path | prefix | regex?, handle(req, res, url, match) }:
 *   - `methods`: the HTTP methods it takes, compared exactly; left out, every method.
 *   - `path`: a URL (or a list of URLs) that must match exactly; `prefix`: the URL must start with it; `regex`: the URL must match it
 *     (its exec result is passed to `handle` as `match`); none of the three: every URL (the store handlers, which decide for themselves).
 *   - `handle` returns true when it answered; false means "not mine after all", and the next route is tried.
 * The query string is not part of the URL that is matched. The first route that matches and answers wins, so the order of the table is the
 * precedence.
 */

/** The match of `route` for this request (truthy), or null. */
export function matchRoute(route, method, url) {
  if (route.methods && !route.methods.includes(method)) return null
  if (route.path !== undefined) return [].concat(route.path).includes(url) ? [url] : null
  if (route.prefix !== undefined) return url.startsWith(route.prefix) ? [url] : null
  if (route.regex) return route.regex.exec(url)
  return [url]
}

/** One line for a route, for tests and docs: `GET /api/config`, `POST /api/jobs/employer/*`, `ANY ^/api/cvs/...$`, `ANY (every URL)`. */
export function describeRoute(route) {
  const methods = route.methods ? route.methods.join('|') : 'ANY'
  const where = route.path !== undefined ? [].concat(route.path).join(' | ') : route.prefix !== undefined ? `${route.prefix}*` : route.regex ? String(route.regex) : '(every URL)'
  return `${methods} ${where}`
}
