// Since 2026-11-30 the Jobs list tier is the fit assessment's (`fitTier`, stamped by python/job_scoring/fit_assess.py), not the Fit Score. Test rows that
// were built for a tier by their score get the fit tier that placement needs, unless the test sets one itself. A row without a score stays without an
// answer (the Not read group). For tests about order, groups and display; the tier rule itself is tested in fitTier.test.js.
export const fitTierFor = (score) => (typeof score !== 'number' ? undefined : score >= 70 ? 'strong' : score >= 55 ? 'possible' : 'weak')

export const withFit = (row) => ('fitTier' in row ? row : { ...row, fitTier: fitTierFor(row.matchScore) })
