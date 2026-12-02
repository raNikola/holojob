/**
 * The name the owner sees for a source. The stored provider value stays what it was (`jobspy` is the key of the ledger, the dedup, the search state and the run
 * history); only the display changes. The LinkedIn engine (JobDrop or JobSpy) is named on the "LinkedIn engine" line of Activity, nowhere else.
 */
const DISPLAY = { jobspy: 'LinkedIn' }

export const sourceLabel = (name) => (typeof name === 'string' && Object.hasOwn(DISPLAY, name.toLowerCase()) ? DISPLAY[name.toLowerCase()] : name)
