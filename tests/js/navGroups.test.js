// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { NAV_ITEMS, VIEWS } from '../../src/modules/appNavigation'
import { NAV_GROUPS, resolveNavGroups } from '../../src/modules/navGroups'

describe('NAV_GROUPS', () => {
  const grouped = NAV_GROUPS.flatMap((group) => group.items)

  it('lists every navigation view exactly once', () => {
    expect([...grouped].sort()).toEqual(NAV_ITEMS.map((item) => item.id).sort())
    expect(new Set(grouped).size).toBe(grouped.length)
  })

  it('pins only the Settings group and has unique group ids', () => {
    expect(NAV_GROUPS.filter((group) => group.pinned).map((group) => group.id)).toEqual(['settings'])
    expect(new Set(NAV_GROUPS.map((group) => group.id)).size).toBe(NAV_GROUPS.length)
  })

  it('has no System group: Quality Audit is in Tools, Sources is in Work, and Activity is in no navigation', () => {
    expect(NAV_GROUPS.some((group) => group.title === 'System')).toBe(false)
    expect(NAV_GROUPS.find((group) => group.title === 'Tools').items).toContain(VIEWS.QUALITY)
    expect(NAV_GROUPS.find((group) => group.title === 'Work').items).toContain(VIEWS.SOURCES)
    expect(NAV_ITEMS.some((item) => ['activity', 'companies', 'source-performance'].includes(item.id))).toBe(false)
    expect(NAV_ITEMS.find((item) => item.id === VIEWS.SOURCES)).toMatchObject({ label: 'Sources' })
    expect(NAV_GROUPS.at(-1)).toMatchObject({ id: 'settings', pinned: true })
  })

  it('a retired view id lands on its new place and sets the tab it opens on, so no refresh shows a blank screen', async () => {
    const { resolveView, loadInitialView, loadJobsTab, loadSourcesTab, loadCvsTab, isShellView } = await import('../../src/modules/appNavigation')
    const profile = { meta: { onboardingComplete: true } }
    sessionStorage.clear()
    for (const [old, view, check] of [['activity', 'jobs', () => loadJobsTab() === 'activity'], ['companies', 'sources', () => loadSourcesTab() === 'companies'], ['source-performance', 'sources', () => loadSourcesTab() === 'performance'], ['my-cvs', 'cvs', () => loadCvsTab() === 'master'], ['resumes', 'cvs', () => loadCvsTab() === 'tailored']]) {
      sessionStorage.clear()
      expect(resolveView(old)).toBe(view)
      expect(check()).toBe(true)
      sessionStorage.clear()
      sessionStorage.setItem('job-dashboard-active-view', old) // what an older version saved
      const landed = loadInitialView(profile)
      expect(landed).toBe(view)
      expect(isShellView(landed)).toBe(true)
    }
    expect(resolveView('jobs')).toBe('jobs')
    expect(NAV_ITEMS.filter((item) => item.label === 'CVs')).toHaveLength(1)
    expect(NAV_ITEMS.some((item) => ['my-cvs', 'resumes'].includes(item.id))).toBe(false)
    expect(NAV_GROUPS.find((group) => group.title === 'Candidate').items).toContain(VIEWS.CVS)
    expect(NAV_GROUPS.flatMap((group) => group.items).filter((id) => id === VIEWS.CVS)).toHaveLength(1)
    expect(resolveView(null)).toBe(null)
  })

  it('resolves to the NAV_ITEMS entries', () => {
    const resolved = resolveNavGroups().flatMap((group) => group.items)
    expect(resolved).toHaveLength(NAV_ITEMS.length)
    for (const item of resolved) expect(item).toBe(NAV_ITEMS.find((entry) => entry.id === item.id))
  })
})
