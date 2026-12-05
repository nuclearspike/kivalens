import { describe, expect, it } from 'vitest'
import { ACTIVITY_OPTIONS } from '../lib/criteriaOptions'
import { translateData, type Locale } from '.'
import de from './locales/de'
import es from './locales/es'
import fr from './locales/fr'
import itCatalog from './locales/it'
import nl from './locales/nl'
import ptBR from './locales/pt-BR'
import ja from './locales/ja'
import zhHans from './locales/zh-Hans'

// Kiva's activities are listed in the criteria and drawn side by side in the Stats tab's
// activity chart, so two of them read the same in a language look like two figures for one
// activity (German showed Agriculture and Farming both as Landwirtschaft).
const CATALOGS: Record<string, Record<string, string>> = { de, es, fr, it: itCatalog, nl, 'pt-BR': ptBR, ja, 'zh-Hans': zhHans }

// Kiva's own duplicates: one activity under two spellings, which may read the same.
const KIVA_DUPLICATES = [
  ['Computer', 'Computers'],
  ['Landscaping / Gardening', 'Landscaping/Gardening'],
]
const duplicates = (a: string, b: string) => KIVA_DUPLICATES.some((pair) => pair.includes(a) && pair.includes(b))

describe('Kiva’s activity names', () => {
  it('read differently in every language, but for Kiva’s own duplicates', () => {
    const names = ACTIVITY_OPTIONS.map((option) => String(option.value))
    const clashes: string[] = []
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      const seen = new Map<string, string>()
      for (const name of names) {
        const shown = translateData(locale as Locale, name, catalog).toLocaleLowerCase(locale)
        const earlier = seen.get(shown)
        if (earlier !== undefined && earlier !== name && !duplicates(earlier, name)) clashes.push(`${locale}: ${earlier} and ${name} both read ${shown}`)
        else seen.set(shown, name)
      }
    }
    expect(clashes).toEqual([])
  })
})
