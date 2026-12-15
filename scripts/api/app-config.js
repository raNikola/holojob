/**
 * App configuration and the demo bundle: shared by the config, scoring, intelligence and demo routes and by the job list handler.
 *
 * Storage: `getDemoBootstrap` reads the profile, intelligence and scored-jobs files directly (inline fs), or the tracked examples in demo mode.
 */

import path from 'node:path'
import { PROFILE_PATH } from '../save-profile.js'
import { INTELLIGENCE_PATH } from '../save-intelligence.js'
import { ROOT, SCORED_PATH } from './paths.js'
import { jobsFileExists, readJobsFile } from '../master-store.js'

export function getAppConfig() {
  const demoFlag = (process.env.DEMO_MODE ?? '').toLowerCase()
  return {
    demoMode: demoFlag === '1' || demoFlag === 'true',
    version: '1.0.0',
  }
}

function readJsonFile(...paths) {
  for (const filePath of paths) {
    try {
      if (jobsFileExists(filePath)) {
        return readJobsFile(filePath)
      }
    } catch {
      // try next path
    }
  }
  return null
}

export function getDemoBootstrap() {
  const { demoMode } = getAppConfig()
  const exampleProfile = path.join(ROOT, 'data/examples/candidate-profile.example.json')
  const exampleIntelligence = path.join(ROOT, 'data/examples/candidate-intelligence.example.json')
  const exampleJobs = path.join(ROOT, 'data/examples/scored_jobs.example.json')

  if (demoMode) {
    const profile = readJsonFile(exampleProfile)
    const intelligence = readJsonFile(exampleIntelligence)
    const jobs = readJsonFile(exampleJobs)
    if (!profile || !intelligence || !jobs) return null
    return { profile, intelligence, jobs }
  }

  // Outside demo mode these are the user's own files and nothing else: a missing
  // one is an empty state, never filled in from the bundled example.
  const profile = readJsonFile(PROFILE_PATH)
  const intelligence = readJsonFile(INTELLIGENCE_PATH)
  const jobs = readJsonFile(SCORED_PATH)
  if (!profile || !intelligence || !jobs) {
    return null
  }
  return { profile, intelligence, jobs }
}
