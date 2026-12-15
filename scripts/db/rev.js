// Optimistic row revision (SQLITE_MIGRATION_PLAN section 6, rule 6): a writer that read `rev = r` writes
// UPDATE ... SET ..., rev = rev + 1 WHERE <key> = ? AND rev = ?; zero changed rows is a conflict the caller handles.
// Table and column names are code, never input: they are checked against a plain identifier pattern.
const IDENT = /^[a-z][a-z0-9_]*$/

function ident(name) {
  if (!IDENT.test(name)) throw new Error(`unsafe SQL identifier: ${name}`)
  return name
}

/** Returns true when the row was at `expectedRev` and was updated (its rev is now expectedRev + 1), false on a conflict or a missing row. */
export function updateWithRev(db, { table, keyColumn, key, expectedRev, set }) {
  const columns = Object.keys(set)
  if (!columns.length) throw new Error('updateWithRev: nothing to set')
  const assignments = columns.map((c) => `${ident(c)} = ?`).join(', ')
  const sql = `UPDATE ${ident(table)} SET ${assignments}, rev = rev + 1 WHERE ${ident(keyColumn)} = ? AND rev = ?`
  const info = db.prepare(sql).run(...columns.map((c) => set[c]), key, expectedRev)
  return Number(info.changes) === 1
}
