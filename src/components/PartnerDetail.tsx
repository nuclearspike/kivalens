import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button } from '../ui'
import type { Partner } from '../types'
import { useLoanStore, useCriteriaStore } from '../stores'
import { getKivaLoans } from '../api/kiva'
import { freshThen } from '../lib/freshCriteria'
import { countBySector, partnerLoansSearch } from '../lib/partnerLoans'
import { pluralCategory } from '../lib/pluralCategory'
import KivaImage from './KivaImage'
import PartnerSectorChart from './PartnerSectorChart'
import { useI18n } from '../i18n'

interface PartnerDetailProps {
  partner: Partner
  showStatus?: boolean
}

const statusVariant: Record<string, string> = {
  active: 'success',
  inactive: 'secondary',
  paused: 'warning',
  closed: 'danger',
}

function KivaLink({ path, children }: { path: string; children: React.ReactNode }) {
  return (
    <a href={`https://www.kiva.org/${path}`} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

function safeWebsiteUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

export default function PartnerDetail({ partner, showStatus = true }: PartnerDetailProps) {
  const { t, data, date, number, currency, percent, locale } = useI18n()
  const navigate = useNavigate()
  const loans = useLoanStore((s) => s.loans)
  // The lender's own loans are left out of a search; when they arrive, the counts follow.
  const lenderLoansLoading = useLoanStore((s) => s.lenderLoansLoading)
  const startFresh = useCriteriaStore((s) => s.startFresh)

  // This partner's loans as its Show loans search finds them (Reset, then the
  // partner, in MFI Only): counted by that search, so the count here, each bar of
  // the sector chart and the Search page they open all give one number. The search
  // leaves out loans already fully funded and, with a Lender ID, loans the lender
  // has already lent to (Search says how many of those it hides).
  const partnerLoans = useMemo(
    () => (partner.status !== 'active' ? [] : getKivaLoans().matching(freshThen(partnerLoansSearch(partner.id)))),
    // `loans` and `lenderLoansLoading` stand for the loan data and the lender's
    // portfolio behind getKivaLoans(), which the call reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loans, lenderLoansLoading, partner.id, partner.status],
  )
  const loanCount = partnerLoans.length
  // Lives in PartnerDetail so it renders on BOTH the Partners page and the loan Partner tab.
  const sectorRows = useMemo(() => countBySector(partnerLoans), [partnerLoans])

  // This partner's loans and nothing else, or its loans in one sector: what Reset
  // sets, then the partner, as one change, so it is one step in the criteria
  // history and no filter left over from an earlier search hides any of them.
  const searchLoans = (sector?: string) => {
    startFresh(partnerLoansSearch(partner.id, sector))
    navigate('/search')
  }

  const countryNames = partner.countries?.length ? partner.countries.map((c) => data(c.name)).join(', ') : t('unknown')
  const atheistScore = partner.atheistScore
  const showAtheistResearch = !!atheistScore
  const website = safeWebsiteUrl((partner as unknown as { url?: string }).url)

  return (
    <div className="PartnerDetail">
      {loanCount > 0 && (
        <div
          className="d-flex align-items-center justify-content-between mb-2 p-2 rounded"
          style={{ background: 'var(--kl-green-light)' }}
        >
          <span>
            {t(pluralCategory(locale, loanCount) === 'one' ? 'count_fundraising_loans_one' : 'count_fundraising_loans', { count: number(loanCount) })}
          </span>
          <Button size="sm" variant="success" onClick={() => searchLoans()}>
             {t('show_loans')}
          </Button>
        </div>
      )}

      <h2>
        <KivaLink path={`about/where-kiva-works/partners/${partner.id}`}>
          <span
            className="d-inline-block text-center text-white fw-bold align-middle"
            style={{
              width: 18,
              height: 18,
              lineHeight: '18px',
              borderRadius: '50%',
              background: 'var(--kl-green)',
              fontSize: 11,
              marginRight: 6,
              position: 'relative',
              top: -2,
            }}
          >
            K
          </span>
        </KivaLink>
        {partner.name}
        {showStatus && partner.status !== 'active' && (
          <>{' '}
            <Badge bg={statusVariant[partner.status] ?? 'secondary'}>{t(partner.status)}</Badge>
          </>
        )}
      </h2>

      <div className="row">
        <div className="col-lg-6">
          <dl className="dl-horizontal">
            <dt>{t('rating')}</dt>
            <dd>{partner.rating}</dd>
            {partner.status !== 'active' && (
              <>
                <dt>{t('status')}</dt>
                <dd>{t(partner.status)}</dd>
              </>
            )}
            <dt>{t('start_date')}</dt>
            <dd>{date(partner.start_date, { dateStyle: 'medium' })}</dd>
            <dt>{t(partner.countries?.length === 1 ? 'country_2' : 'countries')}</dt>
            <dd>{countryNames}</dd>
            <dt>{t('delinquency')}</dt>
            <dd>
              {percent(partner.delinquency_rate, 3)}{' '}
              {(partner as unknown as { delinquency_rate_note?: string }).delinquency_rate_note}
            </dd>
            <dt>{t('loans_risk_rate')}</dt>
            <dd>{percent(partner.loans_at_risk_rate, 3)}</dd>
            <dt>{t('default')}</dt>
            <dd>
              {percent(partner.default_rate, 3)}{' '}
              {(partner as unknown as { default_rate_note?: string }).default_rate_note}
            </dd>
            <dt>{t('total_raised')}</dt>
            <dd>{currency((partner as unknown as { total_amount_raised?: number }).total_amount_raised)}</dd>
            <dt>{t('loans')}</dt>
            <dd>{number(partner.loans_posted)}</dd>
            <dt>{t('portfolio_yield')}</dt>
            <dd>
              {percent(partner.portfolio_yield, 1)}{' '}
              {(partner as unknown as { portfolio_yield_note?: string }).portfolio_yield_note}
            </dd>
            <dt>{t('profitability')}</dt>
            {partner.profitability != null ? (
              <dd>{percent(partner.profitability, 1)}</dd>
            ) : (
              <dd>{t('unknown')}</dd>
            )}
            <dt>{t('charges_fees_interest')}</dt>
            <dd>{t(partner.charges_fees_and_interest ? 'yes' : 'no')}</dd>
            <dt>{t('currency_ex_loss')}</dt>
            <dd>{percent(partner.currency_exchange_loss_rate, 3)}</dd>
            {website ? (
              <>
                <dt>{t('website')}</dt>
                <dd>
                  <a href={website} target="_blank" rel="noopener noreferrer">
                    {website}
                  </a>
                </dd>
              </>
            ) : null}
          </dl>
        </div>

        <div className="col-lg-6">
          <KivaImage
            image_id={(partner as unknown as { image?: { id: number } }).image?.id}
            image_width={800}
            width={800}
            type="width"
          />
        </div>
      </div>

      {sectorRows.length > 0 && <PartnerSectorChart rows={sectorRows} onSearchSector={searchLoans} />}

      {partner.kl_sp && partner.kl_sp.length > 0 && partner.social_performance_strengths && (
        <div className="mt-3">
          <h3>{t('social_performance_strengths')}</h3>
          <ul>
            {partner.social_performance_strengths.map((sp, i) => (
              <li key={i}>
                <b>{(sp as unknown as { name: string }).name}</b>
                {': '}
                {(sp as unknown as { description: string }).description}
              </li>
            ))}
          </ul>
        </div>
      )}

      {showAtheistResearch && atheistScore && (
        <div className="mt-3">
          <h3>{t('team_research')}</h3>
          <dl className="dl-horizontal">
            <dt>{t('secular_rating')}</dt>
            <dd>{atheistScore.secularRating}</dd>
            <dt>{t('religious_affiliation')}</dt>
            <dd>{atheistScore.religiousAffiliation}</dd>
            <dt>{t('comments_rating')}</dt>
            <dd>{atheistScore.commentsOnSecularRating}</dd>
            <dt>{t('social_rating')}</dt>
            <dd>{atheistScore.socialRating}</dd>
            <dt>{t('comments_rating')}</dt>
            <dd>{atheistScore.commentsOnSocialRating}</dd>
            <dt>{t('review_comments')}</dt>
            <dd>{atheistScore.reviewComments}</dd>
          </dl>
        </div>
      )}
    </div>
  )
}
