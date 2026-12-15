/**
 * The repo root and the data files the /api routes read directly (inline fs, outside the store modules). ROOT is the repo, so the
 * data files live under `<ROOT>/data`; HOLOJOB_DATA_DIR does not move these paths (scripts/data-dir.js is what the store modules use).
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(__dirname, '../..')
export const JOBS_PATH = path.join(ROOT, 'data/jobs/discovered_jobs.json')
export const SCORED_PATH = path.join(ROOT, 'data/jobs/scored_jobs.json')
export const RESUMES_ROOT = path.join(ROOT, 'data/resumes')
