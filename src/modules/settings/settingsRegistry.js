/**
 * The Settings map (docs/redesign/SETTINGS_PLAN.md, sections 2 and 5). One source for the left navigation, the search
 * box and `openSettings(sectionId)`. Pure data: no React, no storage. SettingsHome supplies what each section renders,
 * keyed by section id, and tests/js/settingsRegistry.test.js checks that every id has one.
 *
 * A new setting adds a section here under the category where the owner would look for it. It never adds a top-level
 * screen. `risky` marks a section that can raise spend, send data out or delete; search only opens such a section,
 * it never renders its control.
 */

export const SETTINGS_CATEGORIES = [
  { id: 'job-search', title: 'Job search', empty: null },
  { id: 'sources', title: 'Sources', empty: null },
  { id: 'applications', title: 'Applications', empty: null },
  { id: 'ai-costs', title: 'AI & costs', empty: null },
  { id: 'privacy-security', title: 'Privacy & security', empty: null },
  { id: 'data-backups', title: 'Data & backups', empty: null },
  { id: 'scheduling', title: 'Scheduled runs', empty: null },
  { id: 'notifications', title: 'Notifications', empty: null },
  { id: 'system', title: 'System', empty: null },
  { id: 'danger-zone', title: 'Danger zone', empty: null },
]

export const SETTINGS_SECTIONS = [
  { id: 'scoring-weights', category: 'job-search', title: 'Scoring weights', keywords: ['weights', 'scoring', 'score', 're-score', 'sliders'] },
  { id: 'list-order', category: 'job-search', title: 'List order adjustments', keywords: ['list order', 'order', 'ranking', 'rank', 'age', 'repost', 'reposts', 'work authorization', 'work mode', 'points', 'recommended', 'jobs list', 'adjustments'] },
  { id: 'title-filter', category: 'job-search', title: 'Title filter', keywords: ['title', 'filter', 'exclude', 'include', 'near', 'vocabulary', 'keywords', 'discovery', 'roles', 're-scrape'] },
  { id: 'complete-profile', category: 'job-search', title: 'Complete your profile', keywords: ['profile', 'questionnaire', 'questions', 'unanswered', 'complete', 'skipped'] },
  { id: 'discovery-options', category: 'sources', title: 'Search sites and ad text', keywords: ['sites', 'linkedin', 'indeed', 'glassdoor', 'jobdrop', 'description', 'descriptions', 'ad text', 'fetch', 'title only', 'sources', 're-scrape', 'job boards', 'boards', 'joberty', 'opt-in', 'terms'] },
  { id: 'source-numbers', category: 'sources', title: 'Retries and reposts', keywords: ['retry', 'retries', 'description', 'empty', 'repost', 'reposts', 'window', 'days', 'sources', 're-scrape'] },
  { id: 'application-tracking', category: 'applications', title: 'Tracking and board columns', keywords: ['tracking', 'tracker', 'board', 'columns', 'stages', 'applications'] },
  { id: 'ai-budget', category: 'ai-costs', title: 'AI budget, provider and usage', risky: 'spend', keywords: ['ai', 'budget', 'limit', 'cost', 'automation', 'provider', 'model', 'prices', 'pricing', 'feature', 'toggles', 'usage', 'ledger', 'cache', 'temperature', 'tokens', 'gate'] },
  { id: 'security', category: 'privacy-security', title: 'Sign-in and devices', keywords: ['sign in', 'login', 'log in', 'password', 'sign out', 'logout', 'devices', 'sessions', 'security', 'lost phone', 'account'] },
  { id: 'secrets', category: 'privacy-security', title: 'Secrets and keys', risky: 'egress', keywords: ['secrets', 'keys', 'api key', 'linkedin', 'li_at', 'cookie', 'privacy', 'security'] },
  { id: 'backup-restore', category: 'data-backups', title: 'Backup / restore', risky: 'delete', keywords: ['backup', 'restore', 'zip', 'import', 'export', 'jobs json'] },
  { id: 'backup-retention', category: 'data-backups', title: 'Old backups', risky: 'delete', keywords: ['backup', 'retention', 'keep', 'newest', 'delete', 'old', 'snapshot', 'disk', 'space'] },
  { id: 'demo-data', category: 'data-backups', title: 'Try with demo data', keywords: ['demo', 'sample', 'fictional'] },
  { id: 'data-migration', category: 'data-backups', title: 'Data migration', keywords: ['migration', 'migrate', 'import', 'export', 'tracking', 'old format', 'status', 'statuses', 'keep', 'saved', 'rejected', 'browser', 'server'] },
  { id: 'scheduled-runs', category: 'scheduling', title: 'Scheduled runs', risky: 'spend', keywords: ['schedule', 'scheduled', 'timer', 'repeat', 'daily', 'weekly', 'monthly', 'recurrence', 'time zone', 'automatic', 'run', 'pipeline', 'pending', 'expired', 'recalculate', 'budget', 'cost'] },
  { id: 'notifications', category: 'notifications', title: 'Notifications', risky: 'egress', keywords: ['notification', 'notifications', 'telegram', 'message', 'alert', 'new matches', 'follow-up', 'bot'] },
  { id: 'updates', category: 'system', title: 'Updates', keywords: ['updates', 'update', 'versions', 'dependencies', 'packages', 'pinned', 'latest', 'jobdrop', 'jobspy', 'pypi', 'npm', 'check'] },
  { id: 'about-source', category: 'system', title: 'About and source code', keywords: ['about', 'source', 'code', 'licence', 'license', 'agpl', 'github', 'version', 'commit'] },
  { id: 'reset-profile', category: 'danger-zone', title: 'Reset profile', risky: 'delete', keywords: ['reset', 'profile', 'onboarding', 'restart', 'start over', 'questionnaire', 'cv library'] },
  { id: 'clear-local-data', category: 'danger-zone', title: 'Clear local data', risky: 'delete', keywords: ['clear', 'reset', 'delete', 'wipe', 'local data'] },
]

export const DEFAULT_SETTINGS_CATEGORY = SETTINGS_CATEGORIES[0].id

export function isCategoryId(id) {
  return SETTINGS_CATEGORIES.some((c) => c.id === id)
}

export function findSection(sectionId) {
  return SETTINGS_SECTIONS.find((s) => s.id === sectionId) ?? null
}

export function sectionsOf(categoryId) {
  return SETTINGS_SECTIONS.filter((s) => s.category === categoryId)
}

/** Sections whose title, keywords or category title contain every word of the query (case-insensitive). Empty query: none. */
export function searchSettings(query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  return SETTINGS_SECTIONS.filter((section) => {
    const category = SETTINGS_CATEGORIES.find((c) => c.id === section.category)
    const haystack = [section.title, category?.title, ...section.keywords].join(' ').toLowerCase()
    return words.every((w) => haystack.includes(w))
  })
}
