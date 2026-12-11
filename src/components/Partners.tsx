import { useState, useMemo, useCallback, useDeferredValue, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Link } from 'react-router-dom'
import { useLatestRef } from '../lib/useLatestRef'
import { markOpenIntent, useRevealOnOpen } from '../lib/useRevealOnOpen'
import { Container, Button, Badge, ListGroup, Form, Row, Col, OverlayTrigger, Popover } from '../ui'
import Select from './KLSelect'
import AanDropdown, { type AanCounts, type AanMode } from './AanDropdown'
import { PARTNER_SLIDER_HELP, RELIGION_HELP, RangeExactControl } from './CriteriaTabs'
import Slider from 'rc-slider'
import RangeHistogram from './RangeHistogram'
import { useRangeReadout } from './useRangeReadout'
import { DATA_MAX_KEYS, PARTNER_SLIDERS as SHARED_PARTNER_SLIDERS, binSpecFor, dataMaxFor } from '../lib/sliderConfig'
import { PARTNER_RANGE_HINTS, type RangeHint } from '../lib/rangeHints'
import { lsj } from '../lib/localStorage'
import { useRangeTotals } from '../lib/useRangeTotals'
import { DEFAULT_PARTNER_FILTERS, partnerFiltersArePristine } from '../lib/partnerFilterDefaults'
import { partnerOptionCounts, partnerRangeDistributions, partnerRangeValues, rangeCounter, type RangeTotal } from '../../server/loanFilter.mjs'
import type { Partner } from '../types'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { freshThen } from '../lib/freshCriteria'
import { partnerCutSearch } from '../lib/partnerCut'
import { getKivaLoans } from '../api/kiva'
import PartnerDetail from './PartnerDetail'
import { useI18n } from '../i18n'
import { pluralCategory } from '../lib/pluralCategory'
import { COUNTRY_OPTIONS, REGION_OPTIONS, RELIGION_OPTIONS, SOCIAL_PERFORMANCE_OPTIONS, type SelectOption } from '../lib/criteriaOptions'

type PartnerFilters = Record<string, unknown>

const STATUS_MULTI_OPTIONS: SelectOption[] = [
  { value: 'active', label: 'active' },
  { value: 'paused', label: 'paused' },
  { value: 'inactive', label: 'inactive' },
  { value: 'closed', label: 'closed' },
]

const CHARGES_OPTIONS: SelectOption[] = [
  { value: '', label: 'show_all' },
  { value: 'true', label: 'only_partners_charge_fees_interest' },
  { value: 'false', label: 'only_partners_not_charge_fees' },
]

const statusBg: Record<string, string | undefined> = {
  active: undefined,
  inactive: 'var(--kl-status-inactive)',
  paused: 'var(--kl-status-paused)',
  closed: 'var(--kl-status-closed)',
}

const statusVariant: Record<string, string> = {
  paused: 'warning',
  inactive: 'secondary',
  closed: 'danger',
}

const PARTNER_SLIDERS: Record<string, { min: number; max: number; step?: number; label: string }> = {
  partner_risk_rating: { min: 0, max: 5, step: 0.5, label: 'risk_rating_stars' },
  partner_arrears: { min: 0, max: 100, step: 0.1, label: 'delinq_rate_percent' },
  loans_at_risk_rate: { min: 0, max: 100, label: 'loans_risk_percent' },
  partner_default: { min: 0, max: 30, step: 0.1, label: 'default_rate_percent' },
  portfolio_yield: { min: 0, max: 100, step: 0.1, label: 'portfolio_yield_percent' },
  profit: { min: -100, max: 100, step: 0.1, label: 'profit_percent' },
  currency_exchange_loss_rate: { min: 0, max: 10, step: 0.1, label: 'currency_exchange_loss_percent' },
  years_on_kiva: { min: 0, max: 12, step: 0.25, label: 'years_kiva' },
  loans_posted: { min: 0, max: 20000, step: 50, label: 'loans_posted' },
  fundraising_loan_count: { min: 0, max: 200, step: 1, label: 'fundraising_loans' },
  secular_rating: { min: 1, max: 4, step: 1, label: 'secular_rating' },
  social_rating: { min: 1, max: 4, step: 1, label: 'social_rating' },
}

function csvToOptions(csv: unknown, options: SelectOption[]) {
  const values = String(csv ?? '')
    .split(',')
    .filter(Boolean)
  return options.filter((option) => values.includes(option.value))
}

function optionsToCsv(options: readonly SelectOption[]) {
  return options.map((option) => option.value).join(',')
}


function FilterRow({
  label,
  aan,
  subLabel,
  hint,
  children,
}: {
  label: string
  aan?: React.ReactNode
  subLabel?: React.ReactNode
  hint?: string
  children: React.ReactNode
}) {
  const { t } = useI18n()
  const localizedLabel = t(label)
  const localizedHint = hint ? t(hint) : undefined
  // Same dotted-underline help affordance as the Search > Partner criteria tab.
  const labelEl = localizedHint ? (
    <OverlayTrigger
      trigger={['hover', 'focus']}
      placement="top"
      overlay={<Popover id={`pop-${label}`}><Popover.Body>{localizedHint}</Popover.Body></Popover>}
    >
      <Form.Label className="small" style={{ borderBottom: 'var(--kl-text-muted) 1px dotted', cursor: 'help' }}>
        {localizedLabel}
      </Form.Label>
    </OverlayTrigger>
  ) : (
    <Form.Label className="small">{localizedLabel}</Form.Label>
  )
  return (
    <Row className="mb-2 align-items-start">
      <Col md={3}>
        {labelEl}
        {subLabel}
      </Col>
      <Col md={9}>
        {aan ? (
          <div className="d-flex gap-1 align-items-start">
            <div className="flex-shrink-0">{aan}</div>
            <div className="flex-grow-1">{children}</div>
          </div>
        ) : (
          children
        )}
      </Col>
    </Row>
  )
}

export function RangeRow({
  label,
  min,
  max,
  step,
  minVal,
  maxVal,
  hint,
  onChange,
  bins,
  rangeHint,
  totalFor,
}: {
  label: string
  min: number
  max: number
  step?: number
  minVal: unknown
  maxVal: unknown
  hint?: string
  onChange: (nextMin: number | null, nextMax: number | null) => void
  /** Partners matching every other filter, binned along this slider (see partnerRangeDistributions). */
  bins?: readonly number[]
  /** Unit and context for the hover hint over a bar (see rangeHints.ts). */
  rangeHint?: RangeHint
  /** Exact number of partners a candidate range would list; shown while a handle moves. */
  totalFor?: (min: number | null, max: number | null) => RangeTotal | null
}) {
  const actualMin = minVal != null && !isNaN(Number(minVal)) ? Number(minVal) : min
  const actualMax = maxVal != null && !isNaN(Number(maxVal)) ? Number(maxVal) : max
  const { t } = useI18n()
  const displayMin = minVal == null ? t('min') : actualMin
  const displayMax = maxVal == null ? t('max') : actualMax
  const spec = useMemo(() => binSpecFor({ min, max, step, label }), [min, max, step, label])
  const { tip, activeBin, trackProps, noteChange, sliderProps } = useRangeReadout({
    bins, spec, min, max, step: step ?? 1, lo: actualMin, hi: actualMax, hint: rangeHint, unit: 'partners', totalFor,
  })

  return (
    <FilterRow
      label={label}
      hint={hint}
      subLabel={
        <div className="small text-muted">
          {displayMin} - {displayMax}
        </div>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 8 }}>
        <div {...trackProps} style={{ flex: 1 }}>
          <RangeHistogram bins={bins} spec={spec} lo={actualMin} hi={actualMax} hoverBin={activeBin} />
          {tip && (
            <div className="kl-range-tip" role="status" style={{ '--at': tip.at } as React.CSSProperties}>
              {tip.lines.map((line, i) => (
                <div key={i} className={i > 0 ? 'kl-range-tip-total' : undefined}>{line}</div>
              ))}
            </div>
          )}
          <Slider
            range
            min={min}
            max={max}
            step={step ?? 1}
            value={[actualMin, actualMax]}
            {...sliderProps}
            onChange={(value) => {
              if (!Array.isArray(value)) return
              noteChange(value)
              onChange(value[0] === min ? null : value[0], value[1] === max ? null : value[1])
            }}
          />
        </div>
        <RangeExactControl
          label={label}
          helpText={hint}
          min={min}
          max={max}
          step={step}
          minVal={minVal}
          maxVal={maxVal}
          onChange={onChange}
        />
      </div>
    </FilterRow>
  )
}

function PartnerListItem({
  partner,
  loanCount,
  selected,
}: {
  partner: Partner
  loanCount: number | null
  selected: boolean
}) {
  const { t, locale } = useI18n()
  const bg = !selected ? statusBg[partner.status] : undefined
  return (
    <ListGroup.Item
      action
      as={Link}
      to={`/partners/${partner.id}`}
      onClick={() => markOpenIntent()}
      active={selected}
      style={bg ? { backgroundColor: bg, position: 'relative' } : { position: 'relative' }}
    >
      <div>
        <div className="fw-semibold">
          {partner.name}
          {partner.status !== 'active' && (
            <>
              {' '}
              <Badge bg={statusVariant[partner.status] ?? 'secondary'} className="ms-1">
                {partner.status}
              </Badge>
            </>
          )}
        </div>
        <div className="text-muted small">
          <div className="d-flex flex-wrap gap-1 mt-1">
            {(partner.countries ?? []).slice(0, 3).map((country) => (
              <span key={country.iso_code} className="partner-pill partner-pill-muted">
                {country.name}
              </span>
            ))}
            {partner.countries && partner.countries.length > 3 ? (
              <span className="partner-pill partner-pill-muted">+{partner.countries.length - 3}</span>
            ) : null}
            {partner.rating ? (
              <span className="partner-pill partner-pill-good">
                {t(pluralCategory(locale, parseFloat(String(partner.rating))) === 'one' ? 'count_stars_one' : 'count_stars', { count: partner.rating })}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      {loanCount != null && loanCount > 0 && (
        <Badge
          bg="success"
          pill
          className="position-absolute"
          style={{ bottom: 6, right: 8, fontSize: '10px' }}
        >
          {loanCount}
        </Badge>
      )}
    </ListGroup.Item>
  )
}

export function Component() {
  const { t, number } = useI18n()
  const loans = useLoanStore((s) => s.loans)
  const downloading = useLoanStore((s) => s.downloading)

  const [nameSearch, setNameSearch] = useState('')
  const { id: routePartnerId } = useParams<{ id: string }>()
  // A partner chosen from the list opens below it on a phone; see useRevealOnOpen.
  const detailRef = useRevealOnOpen<HTMLDivElement>()
  const [resolvedPartner, setResolvedPartner] = useState<Partner | null>(null)
  // Cleared the moment routePartnerId changes to ANYTHING different — to no
  // id, or to a different one — so a still-loading /partners/2 can't show
  // /partners/1's leftover resolved partner while the lookup below catches
  // up. No route id means nothing to show at all, which is fully known from
  // routePartnerId alone; both are applied here (render time), not inside
  // the effect below, which exists only for the async partner lookup itself.
  const [prevRoutePartnerId, setPrevRoutePartnerId] = useState(routePartnerId)
  if (routePartnerId !== prevRoutePartnerId) {
    setPrevRoutePartnerId(routePartnerId)
    setResolvedPartner(null)
  }
  const selectedPartner = routePartnerId ? resolvedPartner : null
  // The one route id a settling poll tick is allowed to write a result for
  // — see useLatestRef for why a layout effect, not the poll's own effect
  // cleanup, has to be what keeps this current. Finding a partner by id from
  // a static, already-loaded list can't itself go stale (unlike a fresh
  // network fetch), but a tick from an OLD id — even one revisited later,
  // e.g. id1 -> id2 -> id1 — must still not resolve after the reset above
  // has already moved on.
  const activeRoutePartnerIdRef = useLatestRef(routePartnerId)
  const [partnerTick, setPartnerTick] = useState(0)
  const [filters, setFilters] = useState<PartnerFilters>({ ...DEFAULT_PARTNER_FILTERS })
  const localizedOptions = useMemo(() => {
    const localize = (options: SelectOption[]) =>
      options.map((option) => ({ ...option, label: t(option.label) }))
    return {
      statuses: localize(STATUS_MULTI_OPTIONS),
      countries: localize(COUNTRY_OPTIONS),
      regions: localize(REGION_OPTIONS),
      socialPerformance: localize(SOCIAL_PERFORMANCE_OPTIONS),
      charges: localize(CHARGES_OPTIONS),
      religions: localize(RELIGION_OPTIONS),
    }
  }, [t])

  useEffect(() => {
    const kl = getKivaLoans()
    if (kl.partnersFromKiva.length > 0) return
    const timer = setInterval(() => {
      if (kl.partnersFromKiva.length > 0) {
        setPartnerTick((t) => t + 1)
        clearInterval(timer)
      }
    }, 500)
    return () => clearInterval(timer)
  }, [downloading])

  // /partners/:id pre-selects the partner; plain /partners shows the
  // placeholder (selectedPartner above already handles that case). The URL
  // is the source of truth for the detail pane. Polls until the partner list
  // has downloaded so cold deep links resolve.
  useEffect(() => {
    if (!routePartnerId) return
    const myRoutePartnerId = routePartnerId
    const wanted = parseInt(routePartnerId, 10)
    const resolve = () => {
      if (activeRoutePartnerIdRef.current !== myRoutePartnerId) return true // superseded; stop polling
      const kl = getKivaLoans()
      const partner = (kl?.partnersFromKiva ?? []).find((p: Partner) => p.id === wanted)
      if (partner) setResolvedPartner(partner)
      return !!partner
    }
    if (resolve()) return
    const timer = setInterval(() => {
      if (resolve()) clearInterval(timer)
    }, 500)
    return () => clearInterval(timer)
  }, [routePartnerId, activeRoutePartnerIdRef])

  const atheistOptionsReady = Boolean(getKivaLoans()?.atheistListProcessed)

  const loanCountMap = useMemo(() => {
    const map: Record<number, number> = {}
    for (const loan of loans) {
      if (loan.status === 'fundraising' && loan.partner_id != null) {
        map[loan.partner_id] = (map[loan.partner_id] ?? 0) + 1
      }
    }
    return map
  }, [loans])

  const { filtered, totalCount } = useMemo(() => {
    const kl = getKivaLoans()
    const allPartners = kl?.partnersFromKiva ?? []
    const total = allPartners.length
    const criteria = {
      ...filters,
      name: nameSearch,
    }

    const results = kl?.filterAllPartners(criteria) ?? []
    return {
      filtered: [...results].sort((a, b) => a.name.localeCompare(b.name)),
      totalCount: total,
    }
    // downloading/partnerTick aren't read above, but getKivaLoans() reads a
    // mutable object those two are known to correlate with changing — they
    // force a recompute exhaustive-deps can't infer from the call alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, nameSearch, downloading, partnerTick])

  // The search that shows the listed partners' loans, and how many loans it finds
  // (Paul, 2026-10-06: "there's NO WAY to transition the partner cut into a bunch
  // of loans"). Counted by the search itself, so the button's number is the number
  // Search then shows. The count follows the filters a render behind
  // (useDeferredValue): typing a name or dragging a handle never waits for a pass
  // over every loan.
  const cut = useMemo(
    () => partnerCutSearch(filters, filtered, (f) => getKivaLoans()?.filterAllPartners(f) ?? []),
    [filters, filtered],
  )
  const countedCut = useDeferredValue(cut)
  const loansReady = !downloading && loans.length > 0
  const cutLoanCount = useMemo(() => {
    if (!countedCut || !loansReady) return 0
    return getKivaLoans().filter(freshThen(countedCut), false).length
    // `loans` stands for the loan data behind getKivaLoans(), which the call reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countedCut, loansReady, loans])
  const startFresh = useCriteriaStore((s) => s.startFresh)
  const navigate = useNavigate()
  const showCutLoans = () => {
    if (!cut) return
    startFresh(cut)
    // The Partner tab is where the filters that came over, or the partners named, can be seen and changed.
    useUtilsStore.getState().setAiCriteriaTab('partner')
    navigate('/search')
  }

  // The histograms behind the sliders: per slider, the partners that match every
  // other filter on this page (the name search included), so each one shows what
  // moving its own handles would add or drop.
  // Years on Kiva, loans posted and fundraising loans keep growing, so those
  // sliders take their upper end from the partners listed here (every status),
  // not from a number fixed when the slider was written.
  const sliderMaxima = useMemo(() => {
    const kl = getKivaLoans()
    if (!kl?.partnersFromKiva?.length) return {} as Record<string, number>
    const values = partnerRangeValues({ loans, activePartners: kl.activePartners, partnerPool: kl.partnersFromKiva, atheistListProcessed: kl.atheistListProcessed }, DATA_MAX_KEYS)
    return Object.fromEntries(DATA_MAX_KEYS.map((key) => [key, dataMaxFor(SHARED_PARTNER_SLIDERS[key], values[key] ?? [])]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loans, downloading, partnerTick])

  const sliderBins = useMemo(() => {
    const kl = getKivaLoans()
    if (!kl?.partnersFromKiva?.length) return null
    if (lsj.get<{ hide_criteria_graphs?: boolean }>('Options').hide_criteria_graphs) return null
    const terms = nameSearch.toUpperCase().match(/(\w+)/g)
    const specs = Object.fromEntries(
      Object.entries(PARTNER_SLIDERS).map(([key, config]) => [key, binSpecFor({ ...config, max: sliderMaxima[key] ?? config.max })]),
    )
    return partnerRangeDistributions(
      { partner: filters },
      { loans, activePartners: kl.activePartners, partnerPool: kl.partnersFromKiva, atheistListProcessed: kl.atheistListProcessed },
      specs,
      terms ? (p: Partner) => terms.every((term) => (p.kl_name_arr || []).some((w) => w.startsWith(term))) : undefined,
    )
    // Same hidden inputs as `filtered` above: the partner data behind getKivaLoans().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, nameSearch, loans, downloading, partnerTick, sliderMaxima])

  // What every dropdown option would mean for this list: beside each option, the
  // number of partners choosing it would give, counted over the partners that
  // match every other filter on the page (name search included). Same graphs,
  // and the same ABC / Count ordering, as the Search page's dropdowns.
  const sortMode = useUtilsStore((s) => s.criteriaSortMode)
  const setSortMode = useUtilsStore((s) => s.setCriteriaSortMode)
  const optionCounts = useMemo(() => {
    const kl = getKivaLoans()
    if (!kl?.partnersFromKiva?.length) return null
    if (lsj.get<{ hide_criteria_graphs?: boolean }>('Options').hide_criteria_graphs) return null
    const terms = nameSearch.toUpperCase().match(/(\w+)/g)
    return partnerOptionCounts(
      { partner: filters },
      { loans, activePartners: kl.activePartners, partnerPool: kl.partnersFromKiva, atheistListProcessed: kl.atheistListProcessed },
      ['status', 'country_code', 'region', 'social_performance', 'religion', 'charges_fees_and_interest'],
      terms ? (p: Partner) => terms.every((term) => (p.kl_name_arr || []).some((w) => w.startsWith(term))) : undefined,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, nameSearch, loans, downloading, partnerTick])
  // Already keyed by option value, which is how KLSelect reads its graph.
  const graphFor = (key: string) => optionCounts?.[key]

  // "Show all" lifts this filter, so its bar is every partner the other filters leave.
  const chargesCounts = optionCounts?.charges_fees_and_interest
  const chargesGraph = chargesCounts
    ? { ...chargesCounts, '': (chargesCounts.true ?? 0) + (chargesCounts.false ?? 0) }
    : undefined

  // What each Any / All / None mode of one dropdown would give: the partners the
  // page lists with that mode, every other filter (name search included) as it
  // stands. Taken when the mode menu opens; nothing to show while no value is chosen.
  const countAanModes = (key: string, canAll = false): AanCounts | null => {
    const kl = getKivaLoans()
    if (!kl?.partnersFromKiva?.length || !filters[key]) return null
    if (lsj.get<{ hide_criteria_graphs?: boolean }>('Options').hide_criteria_graphs) return null
    const modes: AanMode[] = canAll ? ['all', 'any', 'none'] : ['any', 'none']
    const counts: AanCounts = {}
    for (const mode of modes) {
      counts[mode] = kl.filterAllPartners({ ...filters, [`${key}_all_any_none`]: mode, name: nameSearch }).length
    }
    return counts
  }

  // While a slider handle moves: the exact number of partners the page would list with that range.
  const rangeTotals = useRangeTotals({ partner: filters, name: nameSearch }, sliderBins, (current, _group, key) => {
    const kl = getKivaLoans()
    if (!kl?.partnersFromKiva?.length) return null
    const terms = current.name.toUpperCase().match(/(\w+)/g)
    return rangeCounter(
      { partner: current.partner },
      { loans, activePartners: kl.activePartners, partnerPool: kl.partnersFromKiva, atheistListProcessed: kl.atheistListProcessed },
      'partner',
      key,
      { unit: 'partners', accept: terms ? (((p: Partner) => terms.every((term) => (p.kl_name_arr || []).some((w) => w.startsWith(term)))) as never) : undefined },
    )
  })

  const updateFilter = useCallback((key: string, value: unknown) => {
    setFilters((prev) => ({ ...prev, [key]: value }))
  }, [])

  const clearCriteria = useCallback(() => {
    setFilters({ ...DEFAULT_PARTNER_FILTERS })
    setNameSearch('')
  }, [])
  const nothingToReset = partnerFiltersArePristine(filters, nameSearch)

  return (
    <Container fluid className="py-2">
      <div className="row">
        <div className="col-md-4">
          <div style={{ overflowY: 'auto', maxHeight: 'calc(100vh - 80px)', paddingRight: 8 }}>
            {/* Reset lives with the filters it resets, top-left as on Search, and stays
                in reach while the filter column scrolls. */}
            <div className="kl-filter-actions">
              <Button size="sm" variant="secondary" onClick={clearCriteria} disabled={nothingToReset}>
                {t('reset')}
              </Button>
            </div>
            <Form.Control
              type="text"
              size="sm"
              className="mb-2"
              placeholder={t('search_name_ellipsis')}
              value={nameSearch}
              onChange={(e) => setNameSearch(e.target.value)}
            />

            <FilterRow
              label={t('status')}
              aan={
                <AanDropdown
                  id="partner-aan-dropdown"
                  getCounts={() => countAanModes('status')}
                  value={String(filters.status_all_any_none ?? 'any')}
                  onChange={(v) => updateFilter('status_all_any_none', v)}
                />
              }
            >
              <Select
                isMulti
                placeholder=""
                options={localizedOptions.statuses}
                value={csvToOptions(filters.status, localizedOptions.statuses)}
                distribution={graphFor('status')}
                sortMode={sortMode}
                onSortMode={setSortMode}
                onChange={(value) => updateFilter('status', optionsToCsv(value as readonly SelectOption[]))}
                menuPortalTarget={document.body}
                styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }), control: (base) => ({ ...base, minHeight: 34 }) }}
              />
            </FilterRow>

            <FilterRow
              label={t('countries')}
              aan={
                <AanDropdown
                  id="partner-aan-dropdown"
                  getCounts={() => countAanModes('country_code')}
                  value={String(filters.country_code_all_any_none ?? 'any')}
                  onChange={(v) => updateFilter('country_code_all_any_none', v)}
                />
              }
            >
              <Select
                isMulti
                placeholder=""
                options={localizedOptions.countries}
                value={csvToOptions(filters.country_code, localizedOptions.countries)}
                distribution={graphFor('country_code')}
                sortMode={sortMode}
                onSortMode={setSortMode}
                onChange={(value) => updateFilter('country_code', optionsToCsv(value as readonly SelectOption[]))}
                menuPortalTarget={document.body}
                styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }), control: (base) => ({ ...base, minHeight: 34 }) }}
              />
            </FilterRow>

            <FilterRow
              label={t('region_2')}
              aan={
                <AanDropdown
                  id="partner-aan-dropdown"
                  getCounts={() => countAanModes('region')}
                  value={String(filters.region_all_any_none ?? 'any')}
                  onChange={(v) => updateFilter('region_all_any_none', v)}
                />
              }
            >
              <Select
                isMulti
                placeholder=""
                options={localizedOptions.regions}
                value={csvToOptions(filters.region, localizedOptions.regions)}
                distribution={graphFor('region')}
                sortMode={sortMode}
                onSortMode={setSortMode}
                onChange={(value) => updateFilter('region', optionsToCsv(value as readonly SelectOption[]))}
                menuPortalTarget={document.body}
                styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }), control: (base) => ({ ...base, minHeight: 34 }) }}
              />
            </FilterRow>

            <FilterRow
              label={t('social_performance_2')}
              aan={
                <AanDropdown
                  canAll
                  id="partner-aan-dropdown"
                  getCounts={() => countAanModes('social_performance', true)}
                  value={String(filters.social_performance_all_any_none ?? 'all')}
                  onChange={(v) => updateFilter('social_performance_all_any_none', v)}
                />
              }
            >
              <Select
                isMulti
                placeholder=""
                options={localizedOptions.socialPerformance}
                value={csvToOptions(filters.social_performance, localizedOptions.socialPerformance)}
                distribution={graphFor('social_performance')}
                sortMode={sortMode}
                onSortMode={setSortMode}
                onChange={(value) => updateFilter('social_performance', optionsToCsv(value as readonly SelectOption[]))}
                menuPortalTarget={document.body}
                styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }), control: (base) => ({ ...base, minHeight: 34 }) }}
              />
            </FilterRow>

            <FilterRow label={t('charges_interest')}>
              <Select
                placeholder=""
                options={localizedOptions.charges}
                value={localizedOptions.charges.find((o) => o.value === String(filters.charges_fees_and_interest ?? '')) ?? null}
                distribution={chargesGraph}
                sortMode={sortMode}
                onSortMode={setSortMode}
                onChange={(value) => updateFilter('charges_fees_and_interest', (value as SelectOption | null)?.value ?? '')}
                menuPortalTarget={document.body}
                styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }), control: (base) => ({ ...base, minHeight: 34 }) }}
              />
            </FilterRow>

            <FilterRow
              label={t('religion')}
              hint={RELIGION_HELP}
              aan={
                <AanDropdown
                  id="partner-aan-dropdown"
                  getCounts={() => countAanModes('religion')}
                  value={String(filters.religion_all_any_none ?? 'any')}
                  onChange={(v) => updateFilter('religion_all_any_none', v)}
                />
              }
            >
              <Select
                isMulti
                placeholder=""
                options={localizedOptions.religions}
                value={csvToOptions(filters.religion, localizedOptions.religions)}
                distribution={graphFor('religion')}
                sortMode={sortMode}
                onSortMode={setSortMode}
                onChange={(value) => updateFilter('religion', optionsToCsv(value as readonly SelectOption[]))}
                menuPortalTarget={document.body}
                styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }), control: (base) => ({ ...base, minHeight: 34 }) }}
              />
            </FilterRow>

            {Object.entries(PARTNER_SLIDERS)
              .filter(([key]) => atheistOptionsReady || (key !== 'secular_rating' && key !== 'social_rating'))
              .map(([key, config]) => (
                <RangeRow
                  key={key}
                  label={config.label}
                  min={config.min}
                  max={sliderMaxima[key] ?? config.max}
                  step={config.step}
                  minVal={filters[`${key}_min`]}
                  maxVal={filters[`${key}_max`]}
                  hint={PARTNER_SLIDER_HELP[key]}
                  bins={sliderBins?.[key]}
                  rangeHint={PARTNER_RANGE_HINTS[key]}
                  totalFor={rangeTotals('partner', key)}
                  onChange={(nextMin, nextMax) => {
                    updateFilter(`${key}_min`, nextMin)
                    updateFilter(`${key}_max`, nextMax)
                  }}
                />
              ))}
          </div>
        </div>

        <div className="col-md-3 kl-partner-list-col">
          <div className="kl-partner-list-head">
            <span className="small text-muted">
               {t('showing_shown_total_partners', {
                 shown: number(filtered.length),
                 total: number(totalCount),
               })}
            </span>
            {/* One button whose words say why it is off, so nothing appears or moves when the list empties of loans. */}
            <Button
              size="sm"
              variant="primary"
              disabled={!loansReady || !cut || cutLoanCount === 0}
              title={t('partners_show_their_loans_title')}
              onClick={showCutLoans}
            >
              {!loansReady
                ? t('partners_show_their_loans', { count: '…' })
                : cut && cutLoanCount > 0
                  ? t('partners_show_their_loans', { count: number(cutLoanCount) })
                  : t('partners_no_loans_now')}
            </Button>
          </div>
          <div className="kl-partner-list">
            <ListGroup>
              {filtered.map((partner) => (
                <PartnerListItem
                  key={partner.id}
                  partner={partner}
                  loanCount={partner.status === 'active' ? loanCountMap[partner.id] ?? 0 : null}
                  selected={selectedPartner?.id === partner.id}
                />
              ))}
            </ListGroup>
          </div>
        </div>

        <div ref={detailRef} className="col-md-5">
          {selectedPartner ? (
            <div style={{ maxHeight: 'calc(100vh - 80px)', overflowY: 'auto' }}>
              <PartnerDetail partner={selectedPartner} showStatus />
            </div>
          ) : (
            <div className="text-center text-muted" style={{ paddingTop: 60 }}>
              <h3>{t('select_partner_list')}</h3>
              <p>
                {t('browse_all_count_partners_including', {
                  count: number(totalCount),
                })}
              </p>
            </div>
          )}
        </div>
      </div>
    </Container>
  )
}
