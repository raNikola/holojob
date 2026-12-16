/**
 * /api routes: the store handlers. Each owns every route under its own prefix, answers (or declines) for itself, and is where the
 * data-access layer sits: the SQLite migration changes what is behind these functions, not this list.
 * The order is part of the contract: the first handler that answers wins.
 */

import { handleApplicationsRequest } from '../../application-store.js'
import { handleJobStateRequest } from '../../job-state-store.js'
import { handleOwnerDataRequest } from '../../ad-owner-store.js'
import { handleUiPrefsRequest } from '../../ui-prefs-store.js'
import { handleCandidateRequest } from '../../candidate-store.js'
import { handleCalibrationRequest } from '../../calibration-review.js'
import { handleMustRequest } from '../../calibration-musts.js'
import { handleJobHistoryRequest, handleJobTextsRequest } from '../../job-history-read.js'
import { handleJobsAllRequest } from '../../job-all-read.js'
import { handleJobDerivedRequest } from '../../job-derived-read.js'
import { handleJobsListRequest } from '../../job-list.js'
import { readJsonBody } from '../../read-body.js'
import { getAppConfig } from '../app-config.js'
import { ROOT } from '../paths.js'

export const storeRoutes = [
  // Application tracker: the store module owns every route under /api/applications.
  { id: 'store.applications', handle: (req, res, url) => handleApplicationsRequest(req, res, url, { root: ROOT }) },
  { id: 'store.job-state', handle: (req, res, url) => handleJobStateRequest(req, res, url, { root: ROOT }) },
  { id: 'store.ui-prefs', handle: (req, res, url) => handleUiPrefsRequest(req, res, url, { root: ROOT }) },
  { id: 'store.ad-owner-data', handle: (req, res, url) => handleOwnerDataRequest(req, res, url, { root: ROOT }) },
  { id: 'store.candidate', handle: (req, res, url) => handleCandidateRequest(req, res, url, { root: ROOT, demoMode: () => getAppConfig().demoMode }) },
  // Before the review handler: that one answers 404 for any other /api/calibration/ URL.
  { id: 'store.calibration-musts', handle: (req, res, url) => handleMustRequest(req, res, url, { root: ROOT }) },
  { id: 'store.calibration-review', handle: (req, res, url) => handleCalibrationRequest(req, res, url, { root: ROOT }) },
  { id: 'store.job-history', handle: (req, res, url) => handleJobHistoryRequest(req, res, url, { root: ROOT }) },
  { id: 'store.job-texts', handle: (req, res, url) => handleJobTextsRequest(req, res, url, { root: ROOT, readBody: readJsonBody }) },
  { id: 'store.jobs-all', handle: (req, res, url) => handleJobsAllRequest(req, res, url, { root: ROOT }) },
  { id: 'store.job-derived', handle: (req, res, url) => handleJobDerivedRequest(req, res, url, { root: ROOT }) },
  { id: 'store.jobs-list', handle: (req, res, url) => handleJobsListRequest(req, res, url, { root: ROOT, demoMode: () => getAppConfig().demoMode }) },
]
