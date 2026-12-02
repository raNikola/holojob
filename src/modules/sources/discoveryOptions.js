// The LinkedIn search sites and the ad-text fetch mode of Settings > Sources (owner brief 2026-12-02). The server is the master and validates
// (source_settings.py); this file builds the draft from its answer and the request from what changed.

/** { sites: { name: active }, descriptionFetch } from the server's answer (`GET /api/sources`). */
export function discoveryDraftFrom(data) {
  return {
    sites: Object.fromEntries((data?.sites || []).map((site) => [site.name, site.active === true])),
    descriptionFetch: data?.descriptionFetch?.mode || 'after_title_filter',
  }
}

/** The PUT body of what differs from the saved values, or null with nothing changed. A site switch is sent for the changed sites only. */
export function discoveryChanges(draft, data) {
  const saved = discoveryDraftFrom(data)
  const payload = {}
  const sites = Object.fromEntries(Object.keys(draft.sites).filter((name) => draft.sites[name] !== saved.sites[name]).map((name) => [name, draft.sites[name]]))
  if (Object.keys(sites).length) payload.sites = sites
  if (draft.descriptionFetch !== saved.descriptionFetch) payload.descriptionFetch = draft.descriptionFetch
  return Object.keys(payload).length ? payload : null
}
