import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import AuthGate from './components/auth/AuthGate.jsx'
import AppErrorBoundary from './components/ui/AppErrorBoundary.jsx'
import { installAuthFetch } from './modules/auth/authFetch.js'

// The app itself is loaded, and its first reads made, only once the server has said this browser has a session (components/auth/AuthGate.jsx).
const App = lazy(() => import('./App.jsx'))

installAuthFetch()

// The profile, the intelligence and AI Memory are read from the server before the first render (the screens read them synchronously). The wait is bounded: a server that does not answer
// leaves the page with what this browser can show.
const FIRST_READ_MS = 4000
async function prepareApp() {
  const [{ probeApiAvailability }, { flushOnPageHide, hydrateCandidate }, { scrubLegacyCandidateKeys }, { hydrateAiMemory }] = await Promise.all([
    import('./utils/apiAvailability.js'),
    import('./modules/candidate/candidateClient.js'),
    import('./modules/candidate/legacyScrub.js'),
    import('./modules/ai/aiMemory.js'),
  ])
  probeApiAvailability()
  await Promise.race([Promise.all([hydrateCandidate(), hydrateAiMemory()]), new Promise((resolve) => setTimeout(resolve, FIRST_READ_MS))])
  scrubLegacyCandidateKeys()
  window.addEventListener('pagehide', flushOnPageHide)
}

// React prints a render error with its message by default, and that message can quote the owner's data: one fixed line instead.
const reportRenderError = () => console.error('[holojob] a part of the screen failed to render')

createRoot(document.getElementById('root'), { onCaughtError: reportRenderError, onUncaughtError: reportRenderError }).render(
  <StrictMode>
    <AppErrorBoundary>
      <AuthGate prepare={prepareApp}>
        <Suspense fallback={null}>
          <App />
        </Suspense>
      </AuthGate>
    </AppErrorBoundary>
  </StrictMode>,
)
