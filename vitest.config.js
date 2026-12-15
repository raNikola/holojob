import os from 'node:os'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Components are .jsx without a React import; render them with the automatic runtime.
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['tests/js/**/*.test.js'],
    environment: 'node',
    // Four workers at most, so a run does not starve the home server.
    maxWorkers: 4,
    // Node 25+ ships a built-in Web Storage global; without --localstorage-file it shadows the jsdom localStorage / sessionStorage and the
    // DOM tests fail with "Cannot read properties of undefined". The workers start without it (TD-12, docs/DECISIONS.md "Node runtime").
    // `pool` is explicit because the option lives under the pool that runs the files (forks is Vitest 3's default).
    pool: 'forks',
    poolOptions: { forks: { execArgv: ['--no-experimental-webstorage'] } },
    setupFiles: ['tests/js/setup/findingsRoot.js', 'tests/js/setup/realDataGuard.js'],
    // The second guard: owner-private files are fingerprinted before and after the run (catches what a spawned process writes).
    globalSetup: ['tests/js/setup/realDataFingerprint.js'],
    // No test reaches the real data/secrets or a key from the environment; tests that need a store point it at a temp dir.
    env: {
      HOLOJOB_SECRETS_DIR: path.join(os.tmpdir(), `holojob-vitest-secrets-${process.pid}`),
      // No test writes saved AI answers to the real data/interviews, data/resumes or data/analytics.
      HOLOJOB_AI_OUTPUT_DIR: path.join(os.tmpdir(), `holojob-vitest-ai-output-${process.pid}`),
      // No test takes the real run lock or writes the real run log.
      HOLOJOB_PIPELINE_LOCK: path.join(os.tmpdir(), `holojob-vitest-pipeline-${process.pid}.lock`),
      HOLOJOB_ANALYTICS_DIR: path.join(os.tmpdir(), `holojob-vitest-analytics-${process.pid}`),
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
    },
  },
})
