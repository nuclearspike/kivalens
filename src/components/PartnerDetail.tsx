import { useMemo, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button } from '../ui'
import type { Partner } from '../types'
import { useLoanStore, useCriteriaStore } from '../stores'
import { getKivaLoans } from '../api/kiva'
import { freshThen } from '../lib/freshCriteria'
import { countBySector, partnerLoansSearch } from '../lib/partnerLoans'
import { pluralCategory } from '../lib/pluralCategory'
import DrawerLayout, { type DrawerField, type DrawerSection } from './DrawerLayout'
import { SOCIAL_PERFORMANCE_OPTIONS } from '../lib/criteriaOptions'
import KivaImage from './KivaImage'
import PartnerSectorChart from './PartnerSectorChart'
import { useI18n } from '../i18n'

interface PartnerDetailProps {
  partner: Partner
  showStatus?: boolean
  inDrawer?: boolean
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

export default function PartnerDetail({ partner, showStatus = true, inDrawer = false }: PartnerDetailProps) {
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
  const website = safeWebsiteUrl(partner.url)
  const fact = (key: string, value: ReactNode, basic = false, label = t(key)): DrawerField => ({
    key, label, basic, content: value === null ? null : <><dt>{label}</dt><dd>{value}</dd></>,
  })
  const research = (key: string, value: ReactNode, label = t(key)) =>
    fact(key, atheistScore ? value : null, false, label)

  // Keep every known strength editable, even when this partner has none. Retain
  // Kiva's order in Detailed and include any new strengths before catalog updates.
  const strengths = partner.kl_sp?.length ? partner.social_performance_strengths ?? [] : []
  const social = strengths.map(sp => {
    const option = SOCIAL_PERFORMANCE_OPTIONS.find(o => o.value === String(sp.id))
    const label = option ? t(option.label) : sp.name ?? t('unknown')
    return { key: String(sp.id), label, content: <li><b>{sp.name ?? label}</b>{sp.description && ': ' + sp.description}</li> }
  })
  const absent = SOCIAL_PERFORMANCE_OPTIONS.filter(o => !social.some(s => s.key === o.value))
    .map(o => ({ key: o.value, label: t(o.label), content: null }))

  const sections: DrawerSection[] = [
    {
      key: 'available', label: t('fundraising_loans'),
      wrap: children => <div className="kl-partner-available rounded">{children}</div>,
      fields: [
        { key: 'count', label: t('loan_count'), content: loanCount > 0 && <span>
          {t(pluralCategory(locale, loanCount) === 'one' ? 'count_fundraising_loans_one' : 'count_fundraising_loans', { count: number(loanCount) })}
        </span> },
        { key: 'show', label: t('show_loans'), content: loanCount > 0 &&
          <Button size="sm" variant="success" onClick={() => searchLoans()}>{t('show_loans')}</Button> },
      ],
    },
    {
      key: 'identity', label: t('name'),
      fields: [{ key: 'name', label: t('name'), basic: true, content:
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
          {showStatus && !inDrawer && partner.status !== 'active' &&
            <> <Badge bg={statusVariant[partner.status] ?? 'secondary'}>{t(partner.status)}</Badge></>}
        </h2> }],
    },
    {
      key: 'profile', label: t('layout_partner_profile'),
      wrap: children => <dl className="dl-horizontal">{children}</dl>,
      fields: [
        fact('rating', partner.rating, true),
        fact('status', partner.status !== 'active' ? t(partner.status) : null, true),
        fact('start_date', date(partner.start_date, { dateStyle: 'medium' })),
        fact('countries', countryNames, true, t(partner.countries?.length === 1 ? 'country_2' : 'countries')),
        fact('delinquency', <>{percent(partner.delinquency_rate, 3)} {partner.delinquency_rate_note}</>, true),
        fact('loans_risk_rate', percent(partner.loans_at_risk_rate, 3)),
        fact('default_rate_percent', <>{percent(partner.default_rate, 3)} {partner.default_rate_note}</>, true),
        fact('total_raised', currency(partner.total_amount_raised)),
        fact('loans', number(partner.loans_posted)),
        fact('portfolio_yield', <>{percent(partner.portfolio_yield, 1)} {partner.portfolio_yield_note}</>),
        fact('profitability', partner.profitability != null ? percent(partner.profitability, 1) : t('unknown')),
        fact('charges_fees_interest', t(partner.charges_fees_and_interest ? 'yes' : 'no')),
        fact('currency_ex_loss', partner.currency_exchange_loss_rate == null ? t('unknown') : percent(partner.currency_exchange_loss_rate, 3), true),
        fact('website', website ? <a href={website} target="_blank" rel="noopener noreferrer">{website}</a> : null),
      ],
    },
    {
      key: 'photo', label: t('result_photo'),
      fields: [{ key: 'photo', label: t('result_photo'), content: partner.image?.id != null &&
        <KivaImage key={partner.image.id} image_id={partner.image.id} image_width={800} width={800} type="width" /> }],
    },
    {
      key: 'sectors', label: t('fundraising_loans_sector'),
      fields: [{ key: 'chart', label: t('fundraising_loans_sector'), content: sectorRows.length > 0 &&
        <PartnerSectorChart rows={sectorRows} onSearchSector={searchLoans} /> }],
    },
    {
      key: 'social', label: t('social_performance_strengths'), fields: [...social, ...absent],
      wrap: children => <><h3>{t('social_performance_strengths')}</h3><ul>{children}</ul></>,
    },
    {
      key: 'research', label: t('team_research'),
      wrap: children => <><h3>{t('team_research')}</h3><dl className="dl-horizontal">{children}</dl></>,
      fields: [
        research('secular_rating', atheistScore?.secularRating),
        research('religious_affiliation', atheistScore?.religiousAffiliation),
        research('secular_comments', atheistScore?.commentsOnSecularRating, t('drawer_secular_comments')),
        research('social_rating', atheistScore?.socialRating),
        research('social_comments', atheistScore?.commentsOnSocialRating, t('drawer_social_comments')),
        research('review_comments', atheistScore?.reviewComments),
      ],
    },
  ]
  return <div className="PartnerDetail">
    <DrawerLayout tab={inDrawer ? 'partner' : undefined} sections={sections} />
  </div>
}
