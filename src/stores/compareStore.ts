import { create } from 'zustand'
import type { Criteria } from '../types'

// Keep the selections across result pages, even if a later search hides
// them. Resolve loan details from the live catalog when the table opens.
export const useCompareStore = create<{
  selected: Map<number, Criteria>
  toggle: (id: number, criteria: Criteria) => void
  clear: () => void
}>(set => ({
  selected: new Map(),
  toggle: (id, criteria) => set(state => {
    const selected = new Map(state.selected)
    if (selected.has(id)) selected.delete(id)
    else selected.set(id, criteria)
    return { selected }
  }),
  clear: () => set({ selected: new Map() }),
}))
