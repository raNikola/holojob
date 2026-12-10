// The key of one company name: a port of python/job_scoring/company_key.py, so the star in the Jobs list finds the same company the server keeps
// on the watchlist ("Nordeus d.o.o." and "NORDEUS DOO" are one). The two are kept equal by tests/fixtures/company-keys.json, which both test suites read.
// The rule is explained in the Python file; change both together.
import geography from '../../data/geography.json' with { type: 'json' }

const LEGAL_SUFFIXES = [
  'incorporated', 'inc', 'corporation', 'corp', 'company', 'co',
  'limited', 'ltd', 'llc', 'llp', 'lp', 'plc', 'pc', 'apc',
  'gmbh', 'ag', 'kgaa', 'mbh', 'ug',
  'sas', 'sarl', 'eurl', 'snc', 'scs', 'sca', 'sa',
  'spa', 'srl', 'ltda', 'saa', 'sl', 'sll', 'slu',
  'bv', 'nv', 'cv',
  'ab', 'as', 'oy', 'oyj', 'kf', 'sf', 'aps', 'se',
  'jsc', 'pjsc', 'zao', 'ooo', 'doo', 'kft', 'rt', 'zrt',
  'pty', 'pte', 'pvt', 'sdn', 'bhd',
]
const GENERIC_DESCRIPTORS = ['group', 'holdings', 'technologies', 'technology', 'solutions', 'international']
const FOLD = { š: 's', ž: 'z', č: 'c', ć: 'c', đ: 'd', ß: 'ss' }
const SPLIT_FORM = /(?:^| )((?:[a-z] ){1,3}[a-z])$/

// geography.py `_fold`: NFKD, no combining marks, case folded, trimmed of spaces and dots.
const fold = (text) => String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/^[ .]+|[ .]+$/g, '')

let countryNames = null
function isCountryName(text) {
  if (!countryNames) {
    countryNames = new Set()
    for (const country of geography.countries) for (const name of [country.name, ...(country.aliases || [])]) countryNames.add(fold(name))
  }
  return countryNames.has(fold(text))
}

function letters(name) {
  let text = String(name || '').normalize('NFKC').toLowerCase().replace(/[šžčćđß]/g, (c) => FOLD[c])
  text = text.replace(/\([^)]*\)/g, ' ').replace(/&/g, ' and ')
  return text.replace(/[^\p{L}\p{N} ]/gu, ' ').split(' ').filter(Boolean).join(' ')
}

/** The key of one company name ('' only for an empty name). */
export function companyKey(name) {
  const raw = String(name || '').split(/\s+/).filter(Boolean).join(' ')
  let key = letters(raw)
  const split = SPLIT_FORM.exec(key)
  if (split && LEGAL_SUFFIXES.includes(split[1].replace(/ /g, ''))) key = key.slice(0, split.index + (split[0].startsWith(' ') ? 1 : 0)) + split[1].replace(/ /g, '')
  let changed = true
  while (changed) {
    changed = false
    for (const suffix of LEGAL_SUFFIXES) {
      if (key.endsWith(` ${suffix}`)) {
        key = key.slice(0, -suffix.length - 1).trim()
        changed = true
      }
    }
  }
  let words = key.split(' ').filter(Boolean)
  for (const size of [2, 1]) {
    if (words.length > size && isCountryName(words.slice(-size).join(' '))) {
      const rest = words.slice(0, -size)
      if (!['of', 'in', 'for', 'de', 'du'].includes(rest[rest.length - 1])) {
        words = rest
        break
      }
    }
  }
  if (words.length > 1 && GENERIC_DESCRIPTORS.includes(words[words.length - 1])) words = words.slice(0, -1)
  return words.join(' ') || raw.toLowerCase()
}
