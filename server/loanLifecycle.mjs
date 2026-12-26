import { closedAtKiva, forgetLoans } from './translations.mjs'

// Fundraising is a cache membership rule, not the complete lifecycle of a loan.
// Closed borrower content is returned from Kiva per request, never archived here.
export const RECENTLY_FUNDED_TTL_MS = 3 * 60 * 60_000
const BATCH_SIZE = 50
const MAX_IN_FLIGHT_BATCHES = 16
/**
 * How long one /graphql request may wait on Kiva, all its lookups included (each call also stops at
 * eight seconds). It also bounds how long a request asked before a lookup can still be outstanding, so
 * a lookup record is kept at least this long after its answer (pruneLookups).
 */
export const LOOKUP_DEADLINE_MS = 20_000
/** What a lookup sends Kiva; scripts/record-upstream-fixtures.mjs sends the same. */
export const KIVA_LOOKUP_HEADERS = Object.freeze({
  Accept: 'application/json,*/*',
  Referer: 'https://www.kiva.org/',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0',
})

// The catalog holds a loan as fundraising until a refresh publishes one without it. What a lookup
// learns about a catalog loan meanwhile is kept in state.lookupStatuses, id → { status, ask,
// checkedAt }, never borrower content, and knownClosed is what every reader asks.
//
// Kiva's answers rank by `ask`, the order in which this server requested them (nextAsk), never by
// arrival or the clock: an answer to a later request is the newer word even when it arrives first.
// A catalog loan carries the ask of the Kiva answer it was built from (kl_ask, stamped by the refresh:
// its details', or its listing's when the details did not arrive), so a lookup answer counts only when
// it was asked for after that; a refresh's details update the lookup records they cover as they arrive
// (noteRefreshDetails). A fundraising answer is kept as well as a closed one, so an older closed answer
// arriving later cannot take its place.
const CLOSED_STATUSES = ['funded', 'expired', 'unavailable']
const KEPT_STATUSES = ['fundraising', ...CLOSED_STATUSES]

/** The next request to Kiva in the order this server asks: lookups, and a refresh's listing and details. */
export function nextAsk(state) {
  state.kivaAsks = (state.kivaAsks || 0) + 1
  return state.kivaAsks
}

function lookupStatuses(state) {
  if (!(state.lookupStatuses instanceof Map)) state.lookupStatuses = new Map()
  return state.lookupStatuses
}

// Indexes keyed weakly by the array they were built from, so a catalog or snapshot that has been
// replaced is not kept alive by its index.
const catalogIndexes = new WeakMap()
const warmIndexes = new WeakMap()

/** The catalog by id, built again only when state.allLoans is replaced. */
function catalogById(state) {
  const loans = state.allLoans || []
  let byId = catalogIndexes.get(loans)
  if (!byId) catalogIndexes.set(loans, (byId = new Map(loans.map((l) => [l.id, l]))))
  return byId
}

/** The ask of the evidence behind a catalog loan, or 0 for one no refresh of this process built. */
const catalogAsk = (loan) => (Number.isFinite(loan?.kl_ask) ? loan.kl_ask : 0)

function keep(store, id, status, ask, checkedAt) {
  const held = store.get(id)
  if (!held || ask > held.ask) store.set(id, { status, ask, checkedAt })
}

/** The warm snapshot's loan ids until the first publication: a refresh that fails can leave its pages to be expanded again. */
function warmIds(state) {
  // RSS retains the expanded snapshot until the live batch publishes, even
  // when a failed refresh has already replaced the catalog used by lookups.
  const details = state.warmLoans ?? state.warmDetails
  if (!Array.isArray(details) || details === state.allLoans) return null
  let ids = warmIndexes.get(details)
  if (!ids) warmIndexes.set(details, (ids = new Set(details.map((d) => d.id))))
  return ids
}

/**
 * Whether a loan can be presented from this server's own data: the catalog holds it, a refresh in
 * progress has listed it, or the warm snapshot holds it before the first publication. A record about any
 * other loan only orders racing answers, so it becomes forgettable LOOKUP_DEADLINE_MS after its answer
 * and goes at the next prune (pruneLookups): at most about a minute later.
 */
function held(state, id) {
  return catalogById(state).has(id) || !!state.listingIds?.has(id) || !!warmIds(state)?.has(id)
}

/**
 * What these lookup answers say, unless the catalog's word for the loan is newer. Every loan asked about
 * is recorded, so that answers racing for it are ordered whether or not the catalog holds it.
 */
function noteLookups(state, loans, ask) {
  const store = lookupStatuses(state)
  const byId = catalogById(state)
  for (const loan of loans) {
    // Only a verified answer: Kiva's, with no lookup error (an unrecognised status is not one).
    if (loan.kl_status_source !== 'kiva' || loan.kl_lookup_error || !KEPT_STATUSES.includes(loan.status)) continue
    const cached = byId.get(loan.id)
    if (!cached || ask > catalogAsk(cached)) keep(store, loan.id, loan.status, ask, loan.kl_status_checked_at)
  }
  // Swept as it grows, and every minute, so the records about loans the server does not hold stay within
  // what lookups, and the closures in a refresh's details, can add in LOOKUP_DEADLINE_MS plus that minute.
  // The sweep runs when the record has doubled since the last one, so its cost stays proportional to what
  // was added; the floor only spares a small record the work.
  if (store.size > (state.lookupSweepSize ?? 1024)) {
    pruneLookups(state)
    state.lookupSweepSize = Math.max(1024, store.size * 2)
  }
}

/**
 * A refresh's own details, asked for at `ask`. A closed one is kept: the refresh leaves that loan out of
 * its catalog, and a request still holding an older answer for it (a lookup's, or the catalog's) must
 * meet it. A fundraising one updates a record already kept, or is kept for a loan a lookup in flight is
 * asking about, so an older closed answer arriving later cannot take its place. Any other loan the
 * refresh lists needs no record: its catalog carries the order.
 */
export function noteRefreshDetails(state, details, ask, checkedAt = new Date().toISOString()) {
  const store = lookupStatuses(state)
  let asking
  const inFlight = (id) => {
    asking ??= new Set([...(state.loanDetailRequests?.keys() ?? [])].flatMap((key) => key.split(',').map(Number)))
    return asking.has(id)
  }
  for (const loan of details) {
    if (!KEPT_STATUSES.includes(loan.status)) continue
    if (CLOSED_STATUSES.includes(loan.status) || store.has(loan.id) || inFlight(loan.id)) keep(store, loan.id, loan.status, ask, checkedAt)
  }
}

/**
 * Forgets records the catalog has made redundant (no newer than its word for their loan) and records about
 * loans not held (held) once LOOKUP_DEADLINE_MS has passed since their answer: by then no request asked
 * before the record can still be waiting (every wait stops at its request's deadline, lookupBatch). Runs
 * at the end of every refresh, every minute, and as the record grows (noteLookups).
 */
export function pruneLookups(state, now = Date.now()) {
  const store = lookupStatuses(state)
  const byId = catalogById(state)
  for (const [id, entry] of store) {
    const cached = byId.get(id)
    if (cached ? catalogAsk(cached) >= entry.ask
      : !held(state, id) && !(Date.parse(entry.checkedAt) > now - LOOKUP_DEADLINE_MS)) store.delete(id)
  }
}

/** The newest lookup answer for a loan, if it is newer than the catalog's: { status, ask, checkedAt }. */
function lookupBeyondCatalog(state, id) {
  const found = lookupStatuses(state).get(Number(id))
  if (!found) return null
  const cached = catalogById(state).get(Number(id))
  return cached && catalogAsk(cached) >= found.ask ? null : found
}

/**
 * The closed status the server knows for a loan beyond its catalog, or null. A lookup answer newer
 * than the catalog comes first ({ status, checkedAt }), and a fundraising one means not closed; without
 * one, the three-hour funding record ({ status: 'funded', fundedAt }).
 */
export function knownClosed(state, id, now = Date.now(), { fundingOnly = false } = {}) {
  const found = fundingOnly ? null : lookupBeyondCatalog(state, id)
  if (found) return CLOSED_STATUSES.includes(found.status) ? { status: found.status, checkedAt: found.checkedAt } : null
  const marker = recentlyFunded(state, now).find((m) => m.id === Number(id))
  // A catalog built from a newer answer than the one that made the record has the newer word.
  const markedAsk = fundedAsks(state).get(Number(id))
  if (!marker || (Number.isFinite(markedAsk) && catalogAsk(catalogById(state).get(Number(id))) > markedAsk)) return null
  return { status: 'funded', fundedAt: marker.fundedAt }
}

/** These loans without the ones knownClosed reports closed. */
export function withoutKnownClosed(state, loans, now = Date.now()) {
  const ids = new Set([...lookupStatuses(state).keys(), ...recentlyFunded(state, now).map((m) => m.id)])
  const closed = new Set([...ids].filter((id) => knownClosed(state, id, now)))
  return closed.size ? (loans || []).filter((l) => !closed.has(l.id)) : loans
}

// Beside the funding record, the ask of the answer that made each entry, when known
// (state.recentlyFundedAsks), so a catalog built from a newer answer outranks it (knownClosed).
function fundedAsks(state) {
  if (!(state.recentlyFundedAsks instanceof Map)) state.recentlyFundedAsks = new Map()
  return state.recentlyFundedAsks
}

export function recentlyFunded(state, now = Date.now()) {
  const unique = new Map()
  for (const entry of state.recentlyFunded || []) {
    const funded = Date.parse(entry.fundedAt)
    if (Number.isSafeInteger(entry.id) && entry.id > 0 && funded > now - RECENTLY_FUNDED_TTL_MS && funded <= now)
      unique.set(entry.id, { id: entry.id, fundedAt: new Date(funded).toISOString() })
  }
  state.recentlyFunded = [...unique.values()].sort((a, b) => a.id - b.id)
  const asks = fundedAsks(state)
  for (const id of asks.keys()) if (!unique.has(id)) asks.delete(id)
  return state.recentlyFunded.map(entry => ({ ...entry }))
}

/**
 * Records confirmed recent fundings from Kiva's answers, a lookup's or a refresh's. A fresh
 * fundraising or expired status removes a loan's record: it corrects a funding reversal or an
 * extension. Given the `ask` of the answer, a loan for which the server holds a newer word (a newer
 * lookup answer, or a catalog built from a newer listing) is left as it is.
 */
export function observeFundedLoans(state, loans, now = Date.now(), ask = undefined) {
  const entries = new Map(recentlyFunded(state, now).map(entry => [entry.id, entry]))
  const store = lookupStatuses(state)
  const byId = catalogById(state)
  const superseded = (id) => ask !== undefined && ((store.get(id)?.ask ?? -Infinity) > ask || catalogAsk(byId.get(id)) > ask)
  for (const loan of loans) {
    if (superseded(loan.id)) continue
    // Do not invent a funding time, infer funding from absence, or use baskets.
    // Only a string is a time; anything else Kiva might send is no time at all.
    const funded = typeof loan.funded_date === 'string' ? Date.parse(loan.funded_date) : NaN
    if (loan.status === 'funded' && Number.isSafeInteger(loan.id) && loan.id > 0 &&
        funded > now - RECENTLY_FUNDED_TTL_MS && funded <= now) {
      entries.set(loan.id, { id: loan.id, fundedAt: new Date(funded).toISOString() })
      if (ask !== undefined) fundedAsks(state).set(loan.id, ask)
      else fundedAsks(state).delete(loan.id)
    } else if (loan.status === 'fundraising' || loan.status === 'expired') entries.delete(loan.id)
  }
  state.recentlyFunded = [...entries.values()]
  return recentlyFunded(state, now)
}

function shape(loan, source, checkedAt, lookupError) {
  return {
    id: loan.id,
    status: ['fundraising', 'funded', 'expired', 'unavailable'].includes(loan.status) ? loan.status : 'unknown',
    loan_amount: loan.loan_amount,
    funded_amount: loan.funded_amount,
    basket_amount: loan.basket_amount,
    funded_date: loan.funded_date,
    planned_expiration_date: loan.planned_expiration_date,
    description: { texts: { en: loan.description?.texts?.en || '' } },
    kl_repayments: loan.kl_repayments || [],
    kl_status_source: source,
    kl_status_checked_at: checkedAt,
    ...(lookupError ? { kl_lookup_error: lookupError } : {}),
  }
}

/**
 * A loan with the closed status the server knows for it: from the funding record, or from a lookup
 * (earlier_lookup, at the time Kiva answered it). The rest is what `held` holds, the catalog's or an
 * answer's.
 */
function shapeKnownClosed(held, id, closed, lookupError) {
  const funded = closed.status === 'funded'
  return shape({ ...held, id, status: closed.status,
    ...(funded && held?.loan_amount != null ? { funded_amount: held.loan_amount, basket_amount: 0 } : {}),
    ...(closed.fundedAt ? { funded_date: closed.fundedAt } : {}),
  }, closed.fundedAt ? 'recently_funded' : 'earlier_lookup', closed.checkedAt ?? null, lookupError)
}

/** `promise`, or a lookup_busy error at `deadline`, whichever comes first. */
function byDeadline(promise, deadline) {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('lookup_busy')), Math.max(0, deadline - Date.now())) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/**
 * Kiva's answer for one batch of ids, and the ask it was requested at: { ask, loans }. A request for the
 * same batch already in flight is joined. Either way the caller waits no longer than its own deadline,
 * since a joined request may have been started for a request with a later one.
 */
async function lookupBatch(state, ids, processLoan, deadline) {
  state.loanDetailRequests ??= new Map()
  const key = [...ids].sort((a, b) => a - b).join(',')
  const inFlight = state.loanDetailRequests.get(key)
  if (inFlight) return byDeadline(inFlight, deadline)
  if (state.loanDetailRequests.size >= MAX_IN_FLIGHT_BATCHES || Date.now() >= deadline)
    throw new Error('lookup_busy')

  const request = (async () => {
    const ask = nextAsk(state)
    const response = await fetch(`https://api.kivaws.org/v1/loans/${key}.json?app_id=org.kiva.kivalens`, {
      headers: KIVA_LOOKUP_HEADERS,
      signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - Date.now()))),
    })
    // A batch-wide 404 does not prove that every requested ID is gone. Retry the
    // members individually, still under this request's deadline/concurrency cap.
    if (response.status === 404 || response.status === 410) {
      if (ids.length !== 1) throw new Error('batch_not_found')
      const loans = [shape({ id: ids[0], status: 'unavailable' }, 'kiva', new Date().toISOString())]
      noteLookups(state, loans, ask)
      void forgetLoans(ids, { closed: true })
      return { ask, loans }
    }
    if (!response.ok) throw new Error(`kiva_${response.status}`)
    const body = await response.json()
    if (!Array.isArray(body.loans)) throw new Error('invalid_kiva_response')
    const byId = new Map(body.loans.filter(loan => ids.includes(loan?.id)).map(loan => [loan.id, loan]))
    if (body.loans.length && byId.size === 0) throw new Error('mismatched_kiva_response')
    observeFundedLoans(state, [...byId.values()], Date.now(), ask)
    const checkedAt = new Date().toISOString()
    const loans = ids.map(id => {
      const raw = byId.get(id)
      if (!raw) return shape({ id, status: 'unknown' }, 'unverified', null, 'missing_kiva_loan')
      return shape(processLoan(raw), 'kiva', checkedAt,
        ['fundraising', 'funded', 'expired'].includes(raw.status) ? undefined : 'unknown_status')
    })
    // A loan Kiva reports closed keeps no translations (translations.mjs).
    const closed = loans.filter(closedAtKiva).map(loan => loan.id)
    if (closed.length) void forgetLoans(closed, { closed: true })
    // Recorded here, before the request leaves state.loanDetailRequests: a refresh's details arriving
    // in between then find this answer either in flight or kept (noteRefreshDetails).
    noteLookups(state, loans, ask)
    return { ask, loans }
  })()
  state.loanDetailRequests.set(key, request)
  // Removed when the request settles, not when a caller stops waiting for it.
  const release = () => { if (state.loanDetailRequests.get(key) === request) state.loanDetailRequests.delete(key) }
  request.then(release, release)
  return byDeadline(request, deadline)
}

/**
 * What to send for `id`, met with what the server knows now: a lookup asked for later, a catalog built
 * from an answer asked for later, or the funding record. `got` is what this request got (`base`), what
 * it would send so far (`sent`) and the ask of the evidence `sent` stands for (`ask`); the result is the
 * next `got`. A verified answer is replaced only by a newer word. An unverified one (a failed check, a
 * loan Kiva left out, a status it did not recognise) is never passed off as fundraising, and is told as
 * this site always told it (see below). Applied as each batch arrives and again before the request
 * answers, so an answer is checked while every record newer than it is still kept (pruneLookups).
 */
function reconcile(state, id, got, catalog, fundedAtStart) {
  const { base, sent, ask } = got
  const current = catalogById(state).get(id)
  const newer = lookupBeyondCatalog(state, id)
  if (base.kl_lookup_error || base.status === 'unknown') {
    // As this site has always answered a failed check: only a check that could not reach Kiva, and
    // only the three-hour funding record. The page merges each answer as it arrives and acts on that
    // record alone (src/api/kiva.ts fetchDescrAndRepayments), so a closure a lookup found is not told
    // here: it could undo a newer check the page has already taken. Every other reader uses it.
    // The record as the request began, as this site has always read it for a failed check.
    if (base.kl_lookup_error !== 'upstream_unavailable') return got
    const marked = fundedAtStart.get(id)
    return { base, sent: marked ? shapeKnownClosed(catalog.get(id), id, { status: 'funded', fundedAt: marked.fundedAt }, base.kl_lookup_error) : base, ask }
  }
  if (newer && newer.ask > ask && newer.status !== sent.status) {
    const cached = current ?? catalog.get(id)
    if (CLOSED_STATUSES.includes(newer.status)) return { base, sent: shapeKnownClosed(cached ?? sent, id, newer), ask: newer.ask }
    if (cached?.kl_processed) return { base, sent: shape(cached, 'catalog', cached.kl_processed), ask: newer.ask }
    // A newer lookup found it fundraising, but nothing checked holds its figures: the page asks Kiva.
    return { base, sent: shape({ ...cached, ...sent, id, status: 'unknown' }, 'unverified', null, 'newer_lookup_disagrees'), ask }
  }
  if (!newer && current && catalogAsk(current) > ask && sent.status !== current.status) {
    if (current.kl_processed) return { base, sent: shape(current, 'catalog', current.kl_processed), ask: catalogAsk(current) }
    // The catalog's word is newer, but this process never checked the record that carries it.
    return { base, sent: shape({ ...current, ...sent, id, status: 'unknown' }, 'unverified', null, 'newer_lookup_disagrees'), ask }
  }
  if (!newer && sent.kl_status_source === 'catalog') {
    const closed = knownClosed(state, id)
    if (closed) return { base, sent: shapeKnownClosed(catalog.get(id), id, closed), ask }
  }
  return got
}

export async function resolveLoanDetails(state, ids, processLoan, refresh = false) {
  const catalog = new Map(state.allLoans.map(loan => [loan.id, loan]))
  const fundedAtStart = new Map(recentlyFunded(state).map(entry => [entry.id, entry]))
  const got = new Map() // id → what this request got, what it would send, and why (reconcile)
  const settle = (id, answer, ask) => got.set(id, reconcile(state, id, { base: answer, sent: answer, ask }, catalog, fundedAtStart))
  const missing = []
  for (const id of ids) {
    const cached = catalog.get(id)
    // The catalog vouches only for a loan this server's own refresh checked with Kiva
    // (kl_processed). A warm start holds the snapshot's story and schedule with no status or
    // amounts, and its expanded pages carry the snapshot's figures; both are asked of Kiva.
    // A loan known closed is asked of Kiva too, as it will be once the refresh drops it.
    if (!refresh && !knownClosed(state, id) && cached?.kl_processed && cached.description?.texts?.en && Array.isArray(cached.kl_repayments))
      settle(id, shape(cached, 'catalog', cached.kl_processed), catalogAsk(cached))
    else missing.push(id)
  }
  const deadline = Date.now() + LOOKUP_DEADLINE_MS
  const queue = []
  for (let i = 0; i < missing.length; i += BATCH_SIZE) queue.push(missing.slice(i, i + BATCH_SIZE))
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const batch = queue.shift()
      try {
        const { ask, loans } = await lookupBatch(state, batch, processLoan, deadline)
        for (const loan of loans) settle(loan.id, loan, ask)
      } catch (error) {
        if (error.message === 'batch_not_found') { queue.push(...batch.map(id => [id])); continue }
        // Keep available cached content, but never pass a failed check off as a fresh
        // fundraising status or a genuinely empty borrower story.
        for (const id of batch)
          settle(id, shape({ ...catalog.get(id), id, status: 'unknown' }, 'unverified', null, 'upstream_unavailable'), 0)
      }
    }
  }))
  // Again before answering: a record newer than an answer may have arrived while this request waited.
  return ids.map(id => reconcile(state, id, got.get(id), catalog, fundedAtStart).sent)
}
