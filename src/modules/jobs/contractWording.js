// The contract wording an ad's own text uses (owner brief 2026-12-15). Stamped at scoring (`contractWording`, python/job_scoring/ad_text_facts.py: a phrase match plus
// eligibility.b2b_wording). It is WORDING that was detected, never a finding that an ad accepts one form only: the detection cannot prove exclusivity. It blocks nothing,
// changes no Fit and has no chip on the row.

/** The filter's values, as `contractType` holds them, with their labels. */
export const CONTRACT_FILTER_OPTIONS = [
  { value: 'contractor', label: 'Contractor / B2B wording' },
  { value: 'employment', label: 'Employment wording' },
  { value: 'both', label: 'Both' },
  { value: 'none', label: 'Not stated' },
]

/** Whether a row matches the filter's value. "Not stated" also holds an ad too short to read; a row not scored since the field was added matches none of them. */
export function matchesContractType(row, value) {
  if (!value) return true
  const wording = row?.contractWording
  return value === 'none' ? wording === 'none' || wording === 'notext' : wording === value
}

const LINE = {
  contractor: 'Contractor / B2B wording detected in the ad',
  employment: 'Employment wording detected in the ad',
  both: 'Both contractor and employment wording detected in the ad',
  none: 'No contract wording stated in the ad',
  notext: 'The ad has too little text to read its contract wording',
}

/** The Job Details line, or null when the row has not been scored since the field was added (Recalculate scores fills it). */
export const contractLine = (row) => LINE[row?.contractWording] ?? null
