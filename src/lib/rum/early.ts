/**
 * Error reporting, started as early as the page's bundle allows. main.tsx imports this
 * module first, so it runs before every other module main.tsx's own bundle holds (and,
 * in development, before any). The production bundle evaluates its shared chunks first,
 * the stores among them; a problem a store reports while it loads is held by
 * reportProblem and handed over when reporting starts (installErrorReporting). Only the
 * public hosts report (shouldMeasure).
 */
import { COLLECTOR_URL, routeLabel, shouldMeasure } from './config'
import { installErrorReporting, takeErrors } from './errors'
import { makeViewId } from './payload'
import { send } from './send'

/** Whether this page reports at all, decided once. */
export const measuring = shouldMeasure()
/** This page view, shared by the error reports and the timing report. */
export const view = makeViewId()
/** The page the visit landed on. */
export const landing = routeLabel(location.pathname)

if (measuring) {
  // Room for this site's own API requests among the loan photos until the timing
  // module starts observing (the browser's default holds 250 entries).
  try {
    performance.setResourceTimingBufferSize(1000)
  } catch {
    // not supported: some API timings may be missing
  }
  installErrorReporting({
    route: () => routeLabel(location.pathname),
    flush: () => {
      const errors = takeErrors()
      if (errors.length) {
        send(COLLECTOR_URL, { v: 1, view, host: location.host, route: landing, version: __KL_VERSION__, final: false, errors })
      }
    },
  })
}
