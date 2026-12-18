// Retention of on-request backups: nothing goes without the confirmed list, only the listed entries go, and other files are never listed. Temp roots only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyRetention, retentionPlan, writeKeep } from '../../scripts/backup-retention.js'

let root
const make = (rel) => {
  const file = path.join(root, 'data', rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'x'.repeat(10))
}
const exists = (rel) => fs.existsSync(path.join(root, 'data', rel))
const OLD = ['backups/profile-import-20261201-100000/candidate-profile.json', 'backups/browser-state-20261201T100000Z.json', 'profile.bak-20261201-100000/a.json']
const NEW = ['backups/profile-import-20261202-100000/candidate-profile.json', 'backups/browser-state-20261202T100000Z.json', 'profile.bak-20261202-100000/a.json']
const OTHER = ['backups/auto/candidate-profile.json/20261201-100000.json', 'backups/protect-ids.txt', 'backups/mine/notes.txt', 'db/snapshots/cutover-20261201T100000Z.db', 'profile/candidate-profile.json']

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-'))
  for (const rel of [...OLD, ...NEW, ...OTHER]) make(rel)
})

describe('backup retention', () => {
  it('lists the older ones of each kind only, and removes nothing by listing or by saving the number', () => {
    writeKeep(root, 1)
    const plan = retentionPlan(root)
    expect(plan.kinds.flatMap((k) => k.remove.map((r) => r.path)).sort()).toEqual(['data/backups/browser-state-20261201T100000Z.json', 'data/backups/profile-import-20261201-100000', 'data/profile.bak-20261201-100000'])
    expect([...OLD, ...NEW, ...OTHER].every(exists)).toBe(true)
  })

  it('removes exactly the confirmed list, and refuses a list that changed or was not confirmed', () => {
    writeKeep(root, 1)
    const { previewSha } = retentionPlan(root)
    expect(() => applyRetention(root, { previewSha })).toThrow(/Confirm/)
    make('backups/profile-import-20261203-100000/candidate-profile.json')
    expect(() => applyRetention(root, { confirm: true, previewSha })).toThrow(/changed/)
    expect(OLD.every(exists)).toBe(true)
    const out = applyRetention(root, { confirm: true, previewSha: retentionPlan(root).previewSha })
    expect(out.removed).toHaveLength(4)
    expect(OLD.some(exists)).toBe(false)
    expect(OTHER.every(exists)).toBe(true)
    expect(out.plan.removeCount).toBe(0)
  })

  it('refuses a number outside 1 to 100', () => {
    for (const bad of [0, 101, 1.5, '3']) expect(() => writeKeep(root, bad)).toThrow(/whole number/)
  })
})
