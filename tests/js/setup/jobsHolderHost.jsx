// A stand-in for the app shell around the Jobs screen: the holder stays mounted above while the screen is switched away and back, as a tab change does.
import { useState } from 'react'
import { ToastProvider } from '../../../src/context/ToastContext.jsx'
import JobDiscoveryScreen from '../../../src/components/jobs/JobDiscoveryScreen.jsx'
import { JobsProvider } from '../../../src/context/JobsHolder.jsx'

export default function JobsHolderHost() {
  const [shown, setShown] = useState(true)
  return (
    <ToastProvider><JobsProvider>
      <button type="button" onClick={() => setShown((was) => !was)}>host-toggle</button>
      {shown && <JobDiscoveryScreen />}
    </JobsProvider></ToastProvider>
  )
}
