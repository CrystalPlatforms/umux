import React from 'react'
import ReactDOM from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import App from './App'
import { ensureFullscreenViewport } from './viewport'
import { installOverlayScrollbars } from './overlayScrollbars'
import { devWindowTitle } from './devTitle'
import './app.css'

// Claim the whole window before React mounts: zero body margin (no white
// border), full height, no page scrollbar (Issue #4 follow-up).
ensureFullscreenViewport()

// Overlay scrollbars (#105 / story 11): the five scroll regions show a thin
// bar only while scrolling (fading after) or hovered — one shared module
// owns the styles and the flash behavior.
installOverlayScrollbars()

// #143 hunt (2026-12-13): the dev window and the installed app render
// identical chrome, and HITL verdicts kept landing on the wrong window. In
// dev builds the title names itself — production keeps the configured
// "umux".
if (import.meta.env.DEV) {
  const title = devWindowTitle(true)
  if (title) void getCurrentWindow().setTitle(title).catch(() => {})
}

// The boot shell (index.html) painted the app colors while this bundle was
// loading; the mount below renders over the same spot — take the skeleton
// out in the same task so the swap never shows through (quickupdate
// 2026-11-18, the splash removal's no-white-frame rule).
document.getElementById('boot')?.remove()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
