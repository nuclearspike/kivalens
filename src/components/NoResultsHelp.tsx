import { useMemo } from 'react'
import { Alert, Button } from '../ui'
import { useCriteriaStore } from '../stores/criteriaStore'
import { useLoanStore } from '../stores/loanStore'
import { useUtilsStore } from '../stores/utilsStore'
import { getKivaLoans } from '../api/kiva'
import { removalSuggestions, suggestionLine } from '../lib/removalSuggestions'
import { lineText, removalTitle } from '../lib/describeCriteria'
import { useI18n } from '../i18n'
import { kivaDescribeDeps } from '../lib/kivaDescribeDeps'

// Shown in place of the plain "no matching loans" alert: lists the active filters
// causing zero results, with the count each removal would yield and a one-click
// remove, plus an "Ask KivaLens" suggestion shortcut.
export function NoResultsHelp() {
  const i18n = useI18n()
  const { t, data, number } = i18n
  const lastKnown = useCriteriaStore((s) => s.lastKnown)
  const setCriteria = useCriteriaStore((s) => s.setCriteria)
  const startFresh = useCriteriaStore((s) => s.startFresh)
  const showAssistant = useUtilsStore((s) => s.aiServerEnabled && !s.aiWidgetDisabled)
  const openAskKl = useUtilsStore((s) => s.openAskKl)
  const lenderId = useUtilsStore((s) => s.lenderId)

  const showAll = useUtilsStore(s => s.showAllLoans)
  const catalogVersion = useLoanStore(s => s.catalogVersion)
  const balancerDataVersion = useLoanStore(s => s.balancerDataVersion)
  // These versions track changes inside the same loan engine.
  const suggestions = useMemo(() => removalSuggestions(lastKnown, lenderId, getKivaLoans(), showAll),
    [lastKnown, lenderId, catalogVersion, balancerDataVersion, showAll]) // eslint-disable-line react-hooks/exhaustive-deps
  const deps = kivaDescribeDeps(t, data, number)
  const items = suggestions.map(it => suggestionLine(it, deps))

  const chipBase: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    border: '1px solid var(--kl-overlay-border)',
    borderRadius: 999,
    padding: '4px 10px',
    margin: '3px',
    background: 'var(--kl-surface-raised)',
    cursor: 'pointer',
    fontSize: 13,
  }

  return (
    <div className="no-results-help">
      <Alert variant="info" className="not-rounded-top" style={{ marginBottom: 0 }}>
         {t('no_loans_match_current_criteria')}
      </Alert>
      <div style={{ background: 'var(--kl-green-light)', padding: '10px 12px' }}>
        {items.length > 0 ? (
          <>
            <div style={{ fontSize: 12, color: 'var(--kl-text-muted)', marginBottom: 4 }}>
               {t('active_filters_tap_remove_number')}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap' }}>
              {items.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  style={{
                    ...chipBase,
                    borderColor: it.count ? 'var(--kl-green)' : 'var(--kl-border-strong)',
                  }}
                  title={removalTitle(it, it.count, i18n)}
                  aria-label={t('drop_criterion', { criterion: lineText(it) })}
                  onClick={() => setCriteria(it.without(lastKnown))}
                >
                  <span>
                    <strong>{it.label}:</strong> {it.value}
                  </span>
                  {it.count !== undefined && (
                    <span style={{ fontSize: 11, fontWeight: 700, color: it.count ? 'var(--kl-green-text)' : 'var(--kl-text-muted)' }}>
                      {it.count > 0 ? '+' : ''}{number(it.count)}
                    </span>
                  )}
                  <span style={{ color: 'var(--kl-danger-text)', fontWeight: 700 }}>✕</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--kl-text-muted)' }}>{t('no_removable_filters_detected')}</div>
        )}
        <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {showAssistant ? (
            <Button
              size="sm"
              variant="success"
              onClick={() =>
                openAskKl(
                   t('my_search_has_no_matching'),
                )
              }
            >
               ✨ {t('ask_kivalens_suggestion')}
            </Button>
          ) : null}
          <Button size="sm" variant="outline-secondary" onClick={() => startFresh()}>
             {t('reset_all_filters')}
          </Button>
        </div>
      </div>
    </div>
  )
}
