// The SQLite WAL-reset bug (https://sqlite.org/wal.html): SQLite 3.7.0 to 3.51.2 in WAL mode with two or more connections writing or checkpointing at the same
// instant. Fixed in 3.51.3 and in the backports 3.50.7 and 3.44.6. Twin of python/storage/sqlite_guard.py; both run tests/fixtures/sqlite-wal-reset.json.
const FIRST_AFFECTED = [3, 7, 0]
const LAST_AFFECTED = [3, 51, 2]
const BACKPORTS = { '3.44': 6, '3.50': 7 } // line -> first fixed patch of that line

const compare = (a, b) => {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  return 0
}

export function parseVersion(version) {
  const parts = String(version).split('.').slice(0, 3).map(Number)
  while (parts.length < 3) parts.push(0)
  return parts
}

export function isAffected(version) {
  const v = parseVersion(version)
  if (compare(v, FIRST_AFFECTED) < 0 || compare(v, LAST_AFFECTED) > 0) return false
  const fixedFrom = BACKPORTS[`${v[0]}.${v[1]}`]
  return !(fixedFrom !== undefined && v[2] >= fixedFrom)
}

export const describeVersion = (version) => (isAffected(version)
  ? `SQLite ${version} has the WAL-reset bug (3.7.0 to 3.51.2; fixed in 3.51.3, 3.50.7 and 3.44.6)`
  : `SQLite ${version} is not affected by the WAL-reset bug`)
