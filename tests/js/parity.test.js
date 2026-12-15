// JS side of the parity fixtures (tests/fixtures/parity/*.json): rules written twice, in src/ and in python/, read by the same cases on both sides.
// The Python side is tests/python/test_parity_fixtures.py. A case that fails on one side only is a divergence: fix it or record it in
// docs/redesign/PARITY.md, never edit the fixture to hide it.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { deadlineDayOf } from '../../src/modules/jobs/jobDeadline.js'
import { isClosedAd } from '../../src/modules/jobs/jobHistory.js'
import { isNotRead } from '../../src/modules/jobs/matchScore.js'
import { DEFAULT_MATCH_CUTS, matchBandOf, matchCutsOf } from '../../src/modules/jobs/qualification.js'
import { foreignAd } from '../../src/modules/jobs/recommendedWindow.js'
import { clearRemoteText, forgetClearRemoteText, workModeStateOf } from '../../src/modules/jobs/workAuthorization.js'

const load = (name) => JSON.parse(readFileSync(new URL(`../fixtures/parity/${name}.json`, import.meta.url), 'utf8')).cases

describe('parity fixtures, JS side', () => {
  it.each(load('match-band'))('band: $name', ({ row, cuts, band }) => {
    const withCuts = cuts ? { ...row, matchCuts: { high: cuts[0], main: cuts[1] } } : row
    expect(matchBandOf(withCuts)).toBe(band)
  })

  it.each(load('match-cuts'))('cuts: $name', ({ settings, effective }) => {
    const cuts = matchCutsOf(settings) ?? DEFAULT_MATCH_CUTS
    expect([cuts.high, cuts.main]).toEqual(effective)
  })

  it.each(load('not-read'))('not read: $name', ({ row, notRead }) => {
    expect(isNotRead(row)).toBe(notRead)
  })

  it.each(load('clear-remote'))('clear remote wording: $name', ({ description, phrase }) => {
    forgetClearRemoteText()
    expect(clearRemoteText(description)).toBe(phrase)
  })

  it.each(load('remote-mode'))('remote: $name', ({ job, remote }) => {
    forgetClearRemoteText()
    expect(workModeStateOf(job) === 'remote').toBe(remote)
  })

  it.each(load('deadline-day'))('deadline day: $name', ({ expiresAt, day }) => {
    expect(deadlineDayOf({ expiresAt })).toBe(day)
  })

  it.each(load('closed-ad'))('closed ad: $name', ({ row, closed }) => {
    expect(isClosedAd(row)).toBe(closed)
  })

  it.each(load('foreign-ad'))('foreign-language ad: $name', ({ row, foreign }) => {
    expect(foreignAd(row)).toBe(foreign)
  })
})
