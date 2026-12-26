import { useI18n } from '../i18n'
import { amountNeeded } from '../lib/basketPlan'
import { pluralCategory } from '../lib/pluralCategory'
import { detailLabels, visibleDetails, type CardTemplate, type Detail } from '../lib/resultLayout'
import type { KivaLoan } from '../types'
import KivaImage from './KivaImage'

// Use the language menu's SVG collection. Only fetch flags for visible loans.
const flags = import.meta.glob<string>('/node_modules/country-flag-icons/3x2/*.svg', {
  eager: true, query: '?url&no-inline', import: 'default',
})

function CountryFlag({ loan }: { loan: KivaLoan }) {
  const { data } = useI18n()
  const code = loan.location.country_code?.toUpperCase()
  const country = data(loan.location.country)
  const url = flags['/node_modules/country-flag-icons/3x2/' + code + '.svg']
  return url
    ? <img className="kl-result-flag" alt={country} title={country} src={url} />
    : <span className="kl-flag-code" title={country}>{code}</span>
}

export default function ResultCard({ loan, card }: { loan: KivaLoan; card: 'basic' | CardTemplate }) {
  const { t, data, sector, number, currency, locale } = useI18n()
  const photo = card === 'basic' ? 'cover' : card.photo
  function detail(field: Detail) {
    const label = t(detailLabels[field])
    const money = (value: number) => currency(value, { min: 0, max: 2 })
    const months = loan.kls_repaid_in
    switch (field) {
      case 'name': return loan.name
      case 'country': return data(loan.location.country)
      case 'sector': return sector(loan.sector)
      case 'activity': return data(loan.activity)
      case 'use': return loan.use || '—'
      case 'needed': return [label, money(amountNeeded(loan))]
      case 'amount': return [t('amount'), money(loan.loan_amount)]
      case 'borrowers': return [t('borrowers'), number(loan.borrower_count)]
      case 'term': return [t('repayment'), months == null ? '—'
        : t(pluralCategory(locale, months) === 'one' ? 'count_months_one' : 'count_months', { count: number(months) })]
    }
  }

  return <div className="kl-result-card" data-photo={photo} data-basic={card === 'basic'}>
    {photo !== 'none' && <div className="kl-result-image" aria-hidden="true">
      <KivaImage loan={loan} image_width={480} useThumbAsBackground />
    </div>}
    {card === 'basic'
      ? <div className="kl-result-caption"><CountryFlag loan={loan} /><strong>{loan.name}</strong></div>
      : <div className="kl-result-copy">
        {visibleDetails(card).map(field => {
          const value = detail(field)
          return <div key={field} data-detail={field} title={Array.isArray(value) ? value.join(' · ') : value}>
            {field === 'country' && <span aria-hidden="true"><CountryFlag loan={loan} /></span>}
            {Array.isArray(value)
              ? <><span>{value[0]}</span><strong>{value[1]}</strong></>
              : <span>{value}</span>}
          </div>
        })}
      </div>}
  </div>
}
