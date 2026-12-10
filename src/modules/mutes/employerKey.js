// The strict employer key a mute compares: a port of python/job_scoring/employer_key.py (ApplyPack src/employer.ts `employerKey`, ADR 0056). Pure, no imports, so plain Node
// loads it (the server builds the Active list with it). The two ports are held equal by tests/fixtures/employer-keys.json, which both test suites read: change both together.
const LEGAL_FORMS = [
  ['inc'], ['incorporated'], ['llc'], ['llp'], ['lp'], ['ltd'], ['limited'], ['corp'], ['corporation'],
  ['co'], ['plc'], ['pte'], ['pty'], ['pvt'], ['gmbh'], ['ag'], ['kg'], ['se'], ['ug'], ['sa'], ['sas'],
  ['sarl'], ['srl'], ['spa'], ['sl'], ['bv'], ['nv'], ['oy'], ['oyj'], ['ab'], ['as'], ['asa'], ['aps'],
  ['kft'], ['zrt'], ['ou'], ['sro'], ['doo'], ['ooo'],
  ['and', 'co'], ['s', 'a'], ['s', 'l'], ['b', 'v'], ['n', 'v'], ['s', 'r', 'l'], ['s', 'p', 'a'],
  ['s', 'r', 'o'], ['d', 'o', 'o'], ['sp', 'z', 'o', 'o'], ['e', 'v'], ['ug', 'haftungsbeschrankt'],
]

const endsWith = (words, form) => words.length > form.length && form.every((w, i) => words[words.length - form.length + i] === w)

/** The key two spellings of one company share, or null for a name with no letters or digits. */
export function employerKey(name) {
  let words = String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w.length > 0)
  if (words.length > 1 && words[0] === 'the') words = words.slice(1)
  for (;;) {
    const form = LEGAL_FORMS.filter((f) => endsWith(words, f)).sort((a, b) => b.length - a.length)[0]
    if (!form) break
    words = words.slice(0, words.length - form.length)
  }
  return words.length > 0 ? words.join(' ') : null
}

// What a feed writes when it names no employer (python/job_discovery/company_mutes.py PLACEHOLDERS, the authority): such a name is no company, so it is never muted.
export const PLACEHOLDERS = new Set(['unknown', 'yc startup', 'unspecified', 'not named', 'n a', 'none', 'confidential', 'anonymous'])
export const canMute = (name) => {
  const key = employerKey(name)
  return key !== null && !PLACEHOLDERS.has(key)
}
