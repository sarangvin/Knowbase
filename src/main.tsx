import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Analytics } from '@vercel/analytics/react'
import './index.css'
import App from './App.tsx'
import { applyTextSize, readTextSize } from './features/settings/textSize'
import { applyTheme, readTheme } from './features/settings/theme'
import { installApiGate } from './apiGate'
import { installUpdateCheck } from './appVersion'
import { rememberRef } from './vault/remoteSource'
import { captureDeepLink } from './deepLink'
import { installPinchLock } from './pinchLock'
import { isInternal, markAutomation } from './internal'

// Before anything can call the API — see apiGate.ts.
installApiGate()

// A phone keeps the app open for days; see appVersion.ts.
installUpdateCheck()

// iPhone pinch gestures; see pinchLock.ts.
installPinchLock()

// Credit a later sign-up to the reel link that brought them (?ref=yt|ig).
rememberRef()

// Before the first thing that counts a visit.
markAutomation()

// An email's "Start reading" / "Continue learning" link names a note.
captureDeepLink()

// Before the first render, so a reader who chose a larger size never sees
// the app paint at the default and then jump.
applyTextSize(readTextSize())
applyTheme(readTheme())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {/* After captureDeepLink, which takes a reader's own note name out of the
        address, so it is never sent. */}
    <Analytics beforeSend={(event) => (isInternal() ? null : event)} />
  </StrictMode>,
)
