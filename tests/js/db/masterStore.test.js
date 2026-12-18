// The Node side of a store that is master in the database (stage 3): the flag file is accepted for every store the plan allows and for no other, and the
// list cache sees a Python write through the store's revision now that the JSON file is frozen. Temp folders only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeStoreDbs, readConfig, StorageConfigError } from '../../../scripts/db/storage.js'
import { masterStamp } from '../../../scripts/master-store.js'
import { runPython, tempDir } from './helpers.js'

function dataRoot(flags) {
  const root = tempDir()
  fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify(flags))
  return root
}

afterEach(() => closeStoreDbs())

describe('the storage flags, as Python writes them', () => {
  it.each([
    [{ filtered_ads: 'sqlite' }, true],
    [{ job_history: 'sqlite' }, true],
    [{ job_history: 'shadow', filtered_ads: 'shadow' }, true],
    [{ discovered_jobs: 'sqlite' }, false],
    [{ runs: 'sqlite' }, false],
    [{ job_state: 'shadow' }, false],
  ])('%j is %s', (flags, fine) => {
    const root = dataRoot(flags)
    const read = () => readConfig(path.join(root, 'data'))
    if (fine) expect(read()).toEqual(flags)
    else expect(read).toThrow(StorageConfigError)
  })
})

describe('the revision of a master store', () => {
  it('is zero on a fresh instance, and moves with every Python write', async () => {
    const root = dataRoot({})
    expect(masterStamp(root, 'filtered_ads')).toBe('db:0') // a fresh instance: already the database, nothing written
    const script = 'import sys, json, os\nfrom pathlib import Path\n'
      + 'python_dir = Path(os.environ["PYTHONPATH"])\nfor sub in ("job_discovery", "job_scoring"):\n    sys.path.insert(0, str(python_dir / sub))\n'
      + 'from storage import cutover, storage_config as sc\nimport filtered_ads\n'
      + 'root = Path(sys.argv[1])\n'
      + 'doc = filtered_ads.empty(); doc["ads"]["a"] = {"reason": "r", "title": "t"}\n'
      + 'if len(sys.argv) == 2:\n'
      + '    (root / "data" / "jobs").mkdir(parents=True, exist_ok=True)\n'
      + '    (root / "data" / "jobs" / "filtered_ads.json").write_text(json.dumps(doc))\n'
      + '    cutover.cutover(root / "data", "filtered_ads")\n'
      + 'else:\n    doc["ads"]["b"] = {"reason": "r", "title": "u"}\n    filtered_ads.save(root, doc)\n'
    const first = await runPython(script, [root])
    expect(first.stderr).toBe('')
    const one = masterStamp(root, 'filtered_ads')
    expect(one).toMatch(/^db:\d+$/)
    closeStoreDbs()
    const second = await runPython(script, [root, 'write'])
    expect(second.stderr).toBe('')
    expect(masterStamp(root, 'filtered_ads')).not.toBe(one)
  })
})
