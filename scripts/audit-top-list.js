#!/usr/bin/env node
/**
 * What the Recommended list holds, as counts (owner brief 2026-12-19). Read only: the derived view is not rebuilt, no model call, nothing is written.
 * Prints counts and Settings values only: no title, company, text, id or address of any ad.
 *
 *   podman exec holojob node scripts/audit-top-list.js
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { recommendedListRows } from './job-list.js'
import { isClosedAd } from '../src/modules/jobs/jobHistory.js'
import { isNotRead } from '../src/modules/jobs/matchScore.js'

/** The sources whose own page can say an ad is gone: the same (provider, host) pairs as RULES in python/job_discovery/expiry_check.py. */
export const EXPIRY_CHECKED = [['workable', 'jobs.workable.com'], ['stapply', 'jobs.lever.co'], ['stapply', 'builtin.com']]
export const AGE_BUCKETS = [['0-3 days', 3], ['4-7 days', 7], ['8-14 days', 14], ['15-30 days', 30], ['31 days and more', Infinity]]
const SHOWN_SETTINGS = ['allowQualification', 'matchTarget', 'minFitScore', 'matchMainPercent', 'matchHighPercent', 'recommendedPercentile', 'rankExcludeClosed', 'rankWeightAdAge', 'activeWindowDays']
const DAY = 86_400_000

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}
const providerOf = (row) => String(row.provider || 'unknown').toLowerCase()
const checkable = (row) => EXPIRY_CHECKED.some(([provider, host]) => providerOf(row) === provider && hostOf(row.jobUrl) === host)

/** provider, with the job board when it is another name (jobspy:linkedin); a Stapply ad by the host of its address. */
function sourceOf(row) {
  const provider = providerOf(row)
  if (provider === 'stapply') return `stapply:${checkable(row) ? hostOf(row.jobUrl) : 'other hosts'}`
  const site = String(row.site || '').toLowerCase()
  return site && site !== provider ? `${provider}:${site}` : provider
}

function ageOf(row, now) {
  const seen = Date.parse(row.firstSeen ?? '')
  if (!Number.isFinite(seen)) return 'unknown'
  const days = Math.floor((now - seen) / DAY)
  return AGE_BUCKETS.find(([, upTo]) => days <= upTo)[0]
}

const tally = (rows, keyOf) => rows.reduce((counts, row) => ({ ...counts, [keyOf(row)]: (counts[keyOf(row)] ?? 0) + 1 }), {})
const flagged = (row) => isClosedAd(row) || row.historyState === 'expired' || Boolean(row.closedAt)

function figures(rows, now) {
  return {
    ads: rows.length,
    bySource: tally(rows, sourceOf),
    byAge: tally(rows, (row) => ageOf(row, now)),
    expiryCheckable: rows.filter(checkable).length,
    notCheckable: rows.filter((row) => !checkable(row)).length,
    notReadByAi: rows.filter((row) => row.aiEnrichment === 'missing').length,
    noUsableText: rows.filter((row) => isNotRead(row)).length,
    closedOrExpired: rows.filter(flagged).length,
  }
}

/** { settings, window, protected, active } in counts, or null when the list cannot be read. `options` are the list's own (for the tests). */
export async function auditTopList({ now = Date.now, ...options } = {}) {
  const found = await recommendedListRows({ ensureView: async () => {}, now, withActive: true, ...options })
  if (!found) return null
  const at = now()
  const window = found.rows.filter((row) => row.protectedAd !== true)
  return {
    settings: Object.fromEntries(SHOWN_SETTINGS.map((key) => [key, found.settings?.[key] ?? null])),
    window: figures(window, at),
    protected: {
      shownInRecommended: found.rows.length - window.length,
      inActive: found.active.filter((row) => row.protectedAd === true).length,
    },
    active: {
      ads: found.active.length,
      matched: found.active.filter((row) => Number.isInteger(row.matchPercent)).length,
      closedOrExpired: found.active.filter(flagged).length,
    },
  }
}

/** The report as lines. */
export function formatAudit({ settings, window, protected: kept, active }) {
  const table = (counts) => Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key, n]) => `    ${key}: ${n}`)
  const rule = active.matched > 0
    ? `matched ads exist, so a window ad needs match >= ${settings.matchMainPercent ?? 'default'} %, job-ops score >= ${settings.minFitScore} and not Blocked`
    : `no ad is matched, so a window ad needs to be read, not Blocked and score >= ${settings.minFitScore}`
  return [
    'Settings (effective)',
    ...Object.entries(settings).map(([key, value]) => `    ${key}: ${value ?? 'not set'}`),
    `Rule in force: ${rule}`,
    `Recommended window: ${window.ads} ads (Saved and Keep shown beside it: ${kept.shownInRecommended})`,
    '  by source', ...table(window.bySource),
    '  by age since first seen', ...table(window.byAge),
    `  source can be expiry-checked: ${window.expiryCheckable}, cannot: ${window.notCheckable}`,
    `  not read by the AI step: ${window.notReadByAi}, no usable text: ${window.noUsableText}`,
    `  closed or expired flag: ${window.closedOrExpired}`,
    `Protected ads in Active: ${kept.inActive}`,
    `Active list: ${active.ads} ads, matched ${active.matched}, closed or expired flag ${active.closedOrExpired}`,
  ].join('\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await auditTopList()
  if (result) console.log(formatAudit(result))
  else {
    console.error('The Jobs list could not be read; nothing was counted.')
    process.exitCode = 1
  }
}
