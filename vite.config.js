import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { discoveryApiPlugin } from './scripts/vite-discovery-api.js'

/** Folders of the owner's data and credentials that the dev server must never serve. Read by tests/js/auth/staticFiles.test.js. */
export const PRIVATE_DEV_PATHS = [
  '.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/claude-config/**', '**/data/secrets/**',
  ...['ai', 'analytics', 'applications', 'audits', 'backups', 'cache', 'config', 'db', 'intelligence', 'interviews', 'jobs', 'outreach', 'profile', 'resumes'].map((dir) => `**/data/${dir}/**`),
]

export default defineConfig({
  plugins: [react(), tailwindcss(), discoveryApiPlugin()],
  optimizeDeps: {
    include: ['pdfjs-dist'],
  },
  server: {
    // The dev server serves files of the checkout over HTTP with no sign-in in front of it: nothing private may be reachable that way (docs/plans/auth.md 12.2). data/examples stays (the app imports it).
    fs: { deny: PRIVATE_DEV_PATHS },
    watch: {
      // Dev API writes profile/intelligence/jobs under data/ — ignore to avoid full-page reloads
      ignored: ['**/data/**'],
    },
  },
})
