// The route-table access test (owner brief): a route added without an explicit public / private mark fails here, and so does a public mark that is not on the exact public list.
import { describe, expect, it } from 'vitest'
import { PUBLIC_ROUTES } from '../../../scripts/auth/access.js'
import { API_ROUTES, SETTINGS_HANDLERS } from '../../../scripts/api/table.js'

const ALL = [...API_ROUTES.map((r) => ({ kind: 'route', ...r })), ...SETTINGS_HANDLERS.map((r) => ({ kind: 'settings', ...r }))]
const keyOf = (route) => (route.methods?.length === 1 && typeof route.path === 'string' ? `${route.methods[0]} ${route.path}` : null)

describe('every entry is marked', () => {
  it('has an explicit access of public or private (no default, no inheritance)', () => {
    const unmarked = ALL.filter((r) => !['public', 'private'].includes(r.access)).map((r) => r.id)
    expect(unmarked, 'mark each of these with access: "public" or "private"').toEqual([])
  })

  it('a public entry is one method and one exact path, never a prefix, a pattern or a catch-all', () => {
    for (const route of ALL.filter((r) => r.access === 'public')) {
      expect(route.kind, route.id).toBe('route')
      expect(keyOf(route), route.id).not.toBeNull()
      expect(route.prefix, route.id).toBeUndefined()
      expect(route.regex, route.id).toBeUndefined()
    }
  })

  it('the public marks and the public list are the same set, both ways', () => {
    const marked = ALL.filter((r) => r.access === 'public').map(keyOf).sort()
    expect(marked).toEqual([...PUBLIC_ROUTES].sort())
    for (const item of PUBLIC_ROUTES) expect(ALL.filter((r) => keyOf(r) === item), item).toHaveLength(1)
  })

  it('the public list is exactly these four (widening it is a visible change)', () => {
    expect([...PUBLIC_ROUTES]).toEqual(['GET /api/health', 'GET /api/auth/status', 'POST /api/auth/login', 'POST /api/auth/logout'])
  })

  it('ids are unique and every entry has a handler', () => {
    expect(new Set(ALL.map((r) => r.id)).size).toBe(ALL.length)
    for (const route of ALL) expect(typeof route.handle, route.id).toBe('function')
  })
})
