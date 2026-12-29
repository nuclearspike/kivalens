import { useCallback, useState } from 'react'

// Whether the Search page shows its criteria column. Remembered per browser, so a
// lender who works by flipping between saved searches with the facets out of the
// way comes back to that layout. Storage that is blocked or broken means "shown":
// the toggle still works, it is just not remembered.
export const SHOW_CRITERIA_KEY = 'kl_show_criteria'

export function readShowCriteria(): boolean {
  try {
    return localStorage.getItem(SHOW_CRITERIA_KEY) !== 'false'
  } catch {
    return true
  }
}

export function useShowCriteria(reveal = false): [shown: boolean, toggle: () => void] {
  const [shown, setShown] = useState(readShowCriteria)
  const [wasRevealed, setWasRevealed] = useState(false)
  if (reveal !== wasRevealed) {
    setWasRevealed(reveal)
    if (reveal) setShown(true)
  }
  // A guide can reveal the column for this visit. Only the lender's
  // own toggle changes the preference for the next visit.
  const toggle = useCallback(() => {
    setShown(!shown)
    try {
      localStorage.setItem(SHOW_CRITERIA_KEY, String(!shown))
    } catch {
      // not remembered; nothing else depends on it
    }
  }, [shown])
  return [shown, toggle]
}
