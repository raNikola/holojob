import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import AuthGate from './components/auth/AuthGate.jsx'
import { installAuthFetch } from './modules/auth/authFetch.js'

// The app itself is loaded, and its first reads made, only once the server has said this browser has a session (components/auth/AuthGate.jsx).
const App = lazy(() => import('./App.jsx'))

installAuthFetch()

// The profile and the intelligence are read from the server before the first render (the screens read them synchronously). The wait is bounded: a server that does not answer
// leaves the page with what this browser can show.
const FIRST_READ_MS = 4000
async function prepareApp() {
  const [{ probeApiAvailability }, { flushOnPageHide, hydrateCandidate }] = await Promise.all([
    import('./utils/apiAvailability.js'),
    import('./modules/candidate/candidateClient.js'),
    import('./modules/candidate/legacyBrowserCopy.js'),
  ])
  probeApiAvailability()
  await Promise.race([hydrateCandidate(), new Promise((resolve) => setTimeout(resolve, FIRST_READ_MS))])
  window.addEventListener('pagehide', flushOnPageHide)
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthGate prepare={prepareApp}>
      <Suspense fallback={null}>
        <App />
      </Suspense>
    </AuthGate>
  </StrictMode>,
)
