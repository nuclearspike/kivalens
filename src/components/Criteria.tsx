import { useState, useCallback, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { Button, Dropdown } from '../ui'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { balancesWhenLoaded, countSavedSearch, isSearchInForce } from '../stores/criteriaStore'
import { NeedsLenderIdTag } from './LenderIdNotice'
import { useMatchView } from '../lib/savedMatches'
import { SearchInForceTag } from './SearchInForce'
import { showPrompt, showConfirm } from '../lib/dialog'
import { getKivaLoans } from '../api/kiva'
import { CriteriaTabs, type CriteriaTabsHandle } from './CriteriaTabs'
import type { Criteria as CriteriaValues } from '../types'
import { useI18n } from '../i18n'
import CriteriaHistoryMenu from './CriteriaHistoryMenu'

// ---------------------------------------------------------------------------
// Criteria sidebar panel — the search switcher above CriteriaTabs
// ---------------------------------------------------------------------------

export function Criteria() {
  const tabs = useRef<CriteriaTabsHandle>(null)
  return (
    <div>
      <SearchSwitcher readDraft={() => tabs.current?.readDraft()} />
      <CriteriaTabs ref={tabs} />
    </div>
  )
}

/**
 * Reset and the saved-search dropdown: the controls for which search is running.
 * They sit at the top of the criteria column, and with the criteria hidden they sit
 * at the top of the results instead (ResultsHeader), so a lender can flip between
 * saved searches without the facets. Rendered in one place at a time, never twice.
 */
export function SearchSwitcher({ readDraft }: { readDraft?: () => CriteriaValues | undefined }) {
  const { t } = useI18n()
  const startFresh = useCriteriaStore((s) => s.startFresh)
  const loadSearch = useCriteriaStore((s) => s.loadSearch)
  const saveSearch = useCriteriaStore((s) => s.saveSearch)
  const deleteSearch = useCriteriaStore((s) => s.deleteSearch)
  const getSavedSearchNames = useCriteriaStore((s) => s.getSavedSearchNames)
  const lastSwitch = useCriteriaStore((s) => s.lastSwitch)
  const savedSearches = useCriteriaStore((s) => s.savedSearches)
  const current = useCriteriaStore((s) => s.lastKnown)
  const lenderId = useUtilsStore((s) => s.lenderId)

  const [searchNames, setSearchNames] = useState<string[]>(() => getSavedSearchNames())
  // A count is undefined while its search waits for part of the lender's portfolio (countSavedSearch).
  const [searchCounts, setSearchCounts] = useState<Record<string, number | undefined | null>>({})
  const [menuOpen, setMenuOpen] = useState(false)

  const refreshNames = useCallback(() => {
    const names = getSavedSearchNames()
    setSearchNames(names)
    const kl = getKivaLoans()
    if (kl?.isReady()) {
      const savedSearches = useCriteriaStore.getState().savedSearches
      const counts: Record<string, number | undefined | null> = {}
      for (const name of names) {
        const crit = savedSearches[name]
        if (crit) {
          counts[name] = countSavedSearch(kl, crit, useUtilsStore.getState().showAllLoans)
        }
      }
      setSearchCounts(counts)
    } else {
      setSearchCounts({})
    }
  }, [getSavedSearchNames])

  // Recheck hidden searches as well when loans or portfolio data arrive.
  useEffect(() => {
    if (!menuOpen) return
    return useLoanStore.subscribe((s, prev) => {
      if (s.balancerDataVersion !== prev.balancerDataVersion || s.catalogVersion !== prev.catalogVersion ||
          s.downloading !== prev.downloading) refreshNames()
    })
  }, [menuOpen, refreshNames])

  const handleClear = useCallback(() => {
    startFresh()
    refreshNames()
  }, [startFresh, refreshNames])

  const handleLoad = useCallback(
    (name: string) => {
      useMatchView.setState({ subset: null })
      loadSearch(name)
      refreshNames()
    },
    [loadSearch, refreshNames],
  )

  const saveCurrentSearch = useCallback(
    (name: string) => saveSearch(name, readDraft?.()),
    [saveSearch, readDraft],
  )

  const handleSaveAs = useCallback(async () => {
    const name = await showPrompt(t('enter_name_saved_search_criteria'), {
      title: t('save_search'),
    })
    if (name?.trim()) {
      saveCurrentSearch(name.trim())
      refreshNames()
    }
  }, [saveCurrentSearch, refreshNames, t])

  const handleDelete = useCallback(
    async (name: string) => {
      const ok = await showConfirm(t('delete_saved_search_name', { name: t(name) }), {
        title: t('delete_saved_search'),
        confirmLabel: t('delete'),
        danger: true,
      })
      if (ok) {
        deleteSearch(name)
        refreshNames()
      }
    },
    [deleteSearch, refreshNames, t],
  )

  const visibleNames = searchNames.filter(name => searchCounts[name] !== 0)
  return (
    <div className="kl-search-switcher">
        <Button size="sm" onClick={handleClear} style={{ whiteSpace: 'nowrap' }} data-aikl="reset">
          {t('reset')}
        </Button>

        <CriteriaHistoryMenu />

        <Dropdown
          onToggle={(isOpen) => {
            setMenuOpen(isOpen)
            if (isOpen) refreshNames()
          }}
        >
          <Dropdown.Toggle size="sm" id="saved-search-dropdown" className="btn-wrap" style={{ flex: 1 }} data-aikl="saved-searches">
            {lastSwitch ? `‘${t(lastSwitch)}’` : t('saved_searches')}
          </Dropdown.Toggle>
          <Dropdown.Menu className="kl-saved-switcher-menu" style={{ maxHeight: 400, overflowY: 'auto', fontSize: 12 }}>
            {visibleNames.map((name) => {
              // Judged only while the menu is open: the search changes with every
              // keystroke of a Name search, and a closed menu should not compare every
              // saved search on each one.
              const inForce = menuOpen && isSearchInForce(savedSearches[name], current)
              return (
                <Dropdown.Item
                  key={name}
                  active={lastSwitch === name}
                  aria-current={inForce ? 'true' : undefined}
                  onClick={() => handleLoad(name)}
                  style={{ display: 'flex', alignItems: 'center' }}
                >
                  {name in searchCounts ? (
                    <span className="saved-search-count">{searchCounts[name] === null ? '—' : searchCounts[name] ?? '…'}</span>
                  ) : null}
                  <span>{t(name)}</span>
                  {!lenderId && balancesWhenLoaded(savedSearches[name]) ? <NeedsLenderIdTag /> : null}
                  {inForce ? <SearchInForceTag /> : null}
                </Dropdown.Item>
              )
            })}
            {visibleNames.length > 0 ? <Dropdown.Divider /> : null}
            {lastSwitch ? (
              <>
                <Dropdown.Item onClick={() => saveCurrentSearch(lastSwitch)}>{t('re_save_name', { name: t(lastSwitch) })}</Dropdown.Item>
                <Dropdown.Item onClick={() => handleDelete(lastSwitch)}>{t('delete_name', { name: t(lastSwitch) })}</Dropdown.Item>
              </>
            ) : null}
            <Dropdown.Item as={Link} to="/saved">{t('manage_saved_searches')}</Dropdown.Item>
            <Dropdown.Divider />
            <Dropdown.Item onClick={handleSaveAs}>{t('save_current_criteria_ellipsis')}</Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown>
    </div>
  )
}

export default Criteria
