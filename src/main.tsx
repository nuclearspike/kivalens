// First, so errors are kept from as early as the bundle allows (early.ts).
import { landing, measuring, view } from './lib/rum/early'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { router } from './App'
import { I18nProvider, firstLanguageReady } from './i18n'
import { applyThemeChoice, readThemeChoice } from './lib/theme'
import { installGlassLens } from './lib/glassLens'
import { COLLECTOR_URL } from './lib/rum/config'
import { currentVisit } from './lib/visits'
import { initializeSearchDefaults } from './stores/searchDefaults'
import 'rc-slider/assets/index.css'
import './styles/base/index.scss'
import './styles/main.scss'

// Real-user measurement (src/lib/rum): errors are caught from the very start (early.ts),
// and the timing module loads once the page has painted. Only the public hosts report.
if (measuring) {
  const startMeasuring = () => {
    const idle = (cb: () => void) =>
      typeof requestIdleCallback === 'function' ? requestIdleCallback(cb, { timeout: 5000 }) : setTimeout(cb, 2000)
    idle(() => {
      void import('./lib/rum')
        .then((rum) => rum.startRum({ view, route: landing, version: __KL_VERSION__, collector: COLLECTOR_URL }))
        .catch(() => {})
    })
  }
  if (document.readyState === 'complete') startMeasuring()
  else addEventListener('load', startMeasuring, { once: true })
}

// The visit begins when the page does, whichever page that is. It does not wait for the
// Search page to ask: a search made from Partners or Saved before then would be dated
// before the visit, and the start panel would call it the one "you had last time".
initializeSearchDefaults(currentVisit())

// public/theme-init.js already set <html data-theme> before first paint; this
// also brings the browser-chrome colour in line with a forced theme.
applyThemeChoice(readThemeChoice())
// Glass slider handles refract at the rim where the browser can render it.
installGlassLens()

// The first render waits for the reader's own language (no wait for English), so the page never
// opens in English and then changes. It does not render first and translate after: that is the
// flash this prevents.
void firstLanguageReady().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>
    </StrictMode>,
  )
})
