import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { probeApiAvailability } from './utils/apiAvailability.js'
import { flushOnPageHide, hydrateCandidate } from './modules/candidate/candidateClient.js'
import { scrubLegacyCandidateKeys } from './modules/candidate/legacyScrub.js'

probeApiAvailability()

// The profile and the intelligence are read from the server before the first render (the screens read them synchronously). The wait is bounded: a server that does not answer
// leaves the page with what this browser can show.
const FIRST_READ_MS = 4000
const firstRead = Promise.race([hydrateCandidate(), new Promise((resolve) => setTimeout(resolve, FIRST_READ_MS))])
window.addEventListener('pagehide', flushOnPageHide)

firstRead.finally(() => {
  scrubLegacyCandidateKeys()
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})