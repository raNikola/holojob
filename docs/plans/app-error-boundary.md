# Plan: top-level React error boundary (2026-12-19)

Problem: only the Settings sections have an `ErrorBoundary`; a render throw anywhere else unmounts the whole app.

| Step | What | Accepted when |
| --- | --- | --- |
| 1 | `AppErrorBoundary`: fixed text and a Reload button. It never renders the error's message (it can quote private data). | A throwing child shows the text and the button, not the message. |
| 2 | One at the app root (`src/main.jsx`, above `AuthGate` and `Suspense`, so a failed lazy chunk after a deploy is caught too). | Covered by the same component test. |
| 3 | One around the open screen inside `AppShell`, keyed by view or job id: navigation keeps working and another screen resets it. | A test changes the key and the new screen renders. |
| 4 | `createRoot` gets `onCaughtError` / `onUncaughtError` that write one fixed line, so React does not print the error to the console. | Code review; no error object is passed on. |

Sources: standard React practice (class boundary, `getDerivedStateFromError`, React 19 root error callbacks). Own proposal: fixed wording; per-screen boundary keyed by view.
The onboarding wizard and the calibration routes have no screen boundary; the root one covers them.
