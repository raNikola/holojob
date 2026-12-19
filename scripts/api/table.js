/**
 * The /api route table: one ordered list, the order of the old if-chain in scripts/api-handler.js. The first route that matches and
 * answers wins, so moving an entry past another one whose pattern can overlap changes behaviour; tests/js/apiRouteInventory.test.js and
 * tests/js/apiRouteTable.test.js pin the list and the order.
 *
 * A domain can appear twice: its routes were not next to each other in the chain, and the store handlers sit in the middle of it.
 */

import { handleAiSettingsRequest } from '../ai-settings-handler.js'
import { handleNotificationsRequest } from '../notifications-handler.js'
import { handleSchedulesRequest } from '../schedules-handler.js'
import { handleSecretsRequest } from '../secrets-handler.js'
import { handleTelegramRequest } from '../telegram/handler.js'
import { handleSourcesRequest } from '../sources-handler.js'
import { handleWatchlistRequest } from '../watchlist-handler.js'
import { handleMutesRequest } from '../mutes-handler.js'
import { handleSourceAnalyticsRequest } from '../source-analytics-handler.js'
import { handleUpdateCheckRequest } from '../update-check.js'
import { appRoutes, claudeRoutes, healthRoutes } from './routes/system.js'
import { discoveryRoutes } from './routes/discovery.js'
import { scoringRoutes } from './routes/scoring.js'
import { tailorRoutes } from './routes/tailor.js'
import { jobRoutes } from './routes/jobs.js'
import { projectRoutes } from './routes/projects.js'
import { cvAnalysisRoutes, cvFileRoutes } from './routes/cv.js'
import { storeRoutes } from './routes/stores.js'
import { profileRoutes } from './routes/profile.js'
import { backupRoutes } from './routes/backup.js'
import { aiRoutes } from './routes/ai.js'
import { outreachRoutes } from './routes/outreach.js'
import { qualityRoutes } from './routes/quality.js'
import { interviewRoutes } from './routes/interviews.js'
import { authRoutes } from './routes/auth.js'

/** Settings and budget handlers: each is `(req, res) => true when it answered`. They run after the request guard and before the table. */
export const SETTINGS_HANDLERS = [
  { id: 'ai-settings', access: 'private', handle: handleAiSettingsRequest },
  { id: 'schedules', access: 'private', handle: handleSchedulesRequest },
  { id: 'secrets', access: 'private', handle: handleSecretsRequest },
  { id: 'notifications', access: 'private', handle: handleNotificationsRequest },
  { id: 'telegram', access: 'private', handle: handleTelegramRequest },
  { id: 'sources', access: 'private', handle: handleSourcesRequest },
  { id: 'watchlist', access: 'private', handle: handleWatchlistRequest },
  { id: 'mutes', access: 'private', handle: handleMutesRequest },
  { id: 'source-analytics', access: 'private', handle: handleSourceAnalyticsRequest },
  { id: 'update-check', access: 'private', handle: handleUpdateCheckRequest },
]

export const API_ROUTES = [
  ...authRoutes,
  ...appRoutes,
  ...discoveryRoutes,
  ...scoringRoutes,
  ...tailorRoutes,
  ...jobRoutes,
  ...projectRoutes,
  ...claudeRoutes,
  ...cvAnalysisRoutes,
  ...storeRoutes,
  ...cvFileRoutes,
  ...profileRoutes,
  ...backupRoutes,
  ...healthRoutes,
  ...aiRoutes,
  ...outreachRoutes,
  ...qualityRoutes,
  ...interviewRoutes,
]
