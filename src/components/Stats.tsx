import { useMemo, type ReactNode } from 'react'
import { Container, Row, Col } from '../ui'
import { useLoanStore } from '../stores'
import { useI18n } from '../i18n'
import { getKivaLoans } from '../api/kiva'
import YourLending from './YourLending'

function AnimInt({ value }: { value: number }) {
  const { number } = useI18n()
  return <span>{number(Math.round(value))}</span>
}

/**
 * A figure worked out from the fundraising loans: a placeholder on the same line until
 * the catalog is in, never a $0 that is not true. Each line keeps its height, so
 * nothing below moves when the figures arrive.
 */
function CatalogFigure({ ready, children }: { ready: boolean; children: ReactNode }) {
  const { t } = useI18n()
  return ready ? <>{children}</> : <span className="text-muted" aria-label={t('loading_ellipsis')}>…</span>
}

/**
 * The Stats page: live Kiva lending totals.
 * Shows running totals since session start and current fundraising snapshot.
 */
export default function Stats() {
  const { t, tx, relativeTime } = useI18n()
  const loans = useLoanStore((s) => s.loans)
  const catalogReady = !useLoanStore((s) => s.downloading)
  // No loans are coming: the figures say so instead of waiting for ever.
  const catalogFailed = useLoanStore((s) => s.catalogFailed) && !catalogReady
  const runningTotals = useLoanStore((s) => s.runningTotals)

  const totals = runningTotals ?? {
    funded_amount: 0,
    funded_loans: 0,
    new_loans: 0,
    expired_loans: 0,
  }

  const {
    fundedSum,
    stillNeeded,
    basketAmount,
    fundraisingAmount,
    avgPercentFunded,
  } = useMemo(() => {
    const fundraisingLoans = loans.filter((loan) => loan.status === 'fundraising')
    const funded = fundraisingLoans.reduce((sum, loan) => sum + loan.funded_amount, 0)
    const needed = fundraisingLoans.reduce((sum, loan) => sum + (loan.kl_still_needed ?? 0), 0)
    const basket = fundraisingLoans.reduce((sum, loan) => sum + loan.basket_amount, 0)
    const fundraising = fundraisingLoans.reduce((sum, loan) => sum + loan.loan_amount, 0)
    const avgFunded = fundraisingLoans.length
      ? fundraisingLoans.reduce((sum, loan) => sum + (loan.kl_percent_funded ?? 0), 0) /
        fundraisingLoans.length
      : 0

    return {
      fundedSum: funded,
      stillNeeded: needed,
      basketAmount: basket,
      fundraisingAmount: fundraising,
      avgPercentFunded: avgFunded,
    }
  }, [loans])

  const startupTime = getKivaLoans()?.startupTime

  return (
    <Container className="py-3">
      <YourLending />
      <Row>
        <h1>{t('kiva_lending')}</h1>
        <p>
          {startupTime ? `${t('session_started_time', { time: relativeTime(startupTime) })} ` : null}
          {t('stats_updated_periodic_syncs_kivas')}
        </p>
      </Row>
      <Row>
        <Col md={4}>
          <h3>{t('since_session_start')}</h3>
          <dl className="dl-horizontal" style={{ fontSize: 'large' }}>
            <dt>{t('new_loans')}</dt>
            <dd><AnimInt value={totals.new_loans} /></dd>

            <dt>{t('fully_funded')}</dt>
            <dd><AnimInt value={totals.funded_loans} /></dd>

            <dt>{t('expired')}</dt>
            <dd><AnimInt value={totals.expired_loans} /></dd>

            <dt>{t('lending_total')}</dt>
            <dd>$<AnimInt value={totals.funded_amount} /></dd>
          </dl>
        </Col>
        <Col md={4}>
          <h3>{t('fundraising_loans')}</h3>
          {catalogFailed ? (
            <p className="text-muted">
              {tx('fundraising_figures_unavailable', {
                reload: (
                  <button type="button" className="kl-link-button" onClick={() => window.location.reload()}>
                    {t('reload_page')}
                  </button>
                ),
              })}
            </p>
          ) : (
          <dl className="dl-horizontal" style={{ fontSize: 'large' }}>
            <dt>{t('fundraising')}</dt>
            <dd><CatalogFigure ready={catalogReady}>$<AnimInt value={fundraisingAmount} /></CatalogFigure></dd>

            <dt>{t('funded_amount')}</dt>
            <dd><CatalogFigure ready={catalogReady}>$<AnimInt value={fundedSum} /></CatalogFigure></dd>

            <dt>{t('baskets')}</dt>
            <dd><CatalogFigure ready={catalogReady}>$<AnimInt value={basketAmount} /></CatalogFigure></dd>

            <dt>{t('still_needed')}</dt>
            <dd><CatalogFigure ready={catalogReady}>$<AnimInt value={stillNeeded} /></CatalogFigure></dd>

            <dt>{t('average_funded')}</dt>
            <dd><CatalogFigure ready={catalogReady}><AnimInt value={avgPercentFunded} />%</CatalogFigure></dd>
          </dl>
          )}
        </Col>
      </Row>
    </Container>
  )
}
