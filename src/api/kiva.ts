/**
 * kiva.ts - The heart of KivaLens.
 *
 * Port of the 1141-line kiva.js.  All downloading, filtering, sorting,
 * basket management, background resync, hot-loan checking and event
 * notification lives here.  This module is UI-framework-agnostic.
 *
 * Translations applied:
 *   jQuery Deferred  -> async/await + Promises + callback events
 *   linqjs           -> native array methods + arrayUtils helpers
 *   datejs           -> dateUtils helpers
 *   extend(true,…)   -> Object.assign / spread
 *   window.kivaloans -> singleton instance of this class
 */

import type {
  KivaLoan,
  Partner,
  Criteria,
  PartnerCriteria,
  PortfolioCriteria,
  ProgressEvent,
  RunningTotals,
} from '../types'
import { chunk, distinct } from '../lib/arrayUtils'
import { filterLoans, filterPartners as sharedFilterPartners, matchingLoans } from '../../server/loanFilter.mjs'
import { today } from '../lib/dateUtils'
import { monthsUntil } from '../../server/repaymentSchedule.mjs'
import { cl, wait } from '../lib/utils'
import { LOAN_DESCRIPTIONS_FILTER_DEPENDENCY, balancerDependency } from '../lib/filterReadiness'
import type { BalancerResult } from '../stores/criteriaStore'
import type { BalancerSlice, FilterContext } from '../../server/loanFilter.mjs'
import { setAPIOptions, getUrl, limiter, HttpStatusError } from './kivajs/kivaBase'
import { ResultProcessors, reviveRepaymentFacts } from './kivajs/ResultProcessors'
import { req } from './kivajs/req'
import { LoansSearch } from './kivajs/LoansSearch'
import { LoanBatch } from './kivajs/LoanBatch'
import { Partners } from './kivajs/Partners'
import { LenderFundraisingLoans } from './kivajs/LenderFundraisingLoans'
import { processPartnerReligions } from './kivajs/normalizeReligion'
import { mark } from '../lib/rum/marks'
import { catchUpDelayMs } from '../lib/catchUp'
import { reasonOf, reportProblem } from '../lib/reportProblem'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** How long the lender's portfolio distribution is trusted before it is read again. */
const BALANCER_TTL_MS = 60 * 60 * 1000
/** Distinct slice readings kept (lenders x slices x all/active). */
const BALANCER_CACHE_MAX = 50

/** Loans asked of Kiva in one request when a batch came without them: the most LoanBatch puts in one. */
const LEFT_OUT_PER_REQUEST = 100
/** Reported when the page loads the whole catalog from Kiva, the slow way, because this site had none to give. */
const NO_BATCH_READY = 'This site had no loan batch ready, so the catalog was loaded from Kiva'

export type NotifyMessage = {
  loan_load_progress?: ProgressEvent
  loans_loaded?: boolean
  all_descriptions_loaded?: boolean
  failed?: unknown
  loan_not_fundraising?: KivaLoan
  loan_updated?: KivaLoan
  running_totals_change?: RunningTotals
  lender_loans_event?: string
  filter_dependency_event?: { key: string; state: 'started' | 'done' }
  /** The lender's portfolio distribution for one balancer slice was read, or could not be. */
  balancer_data_event?: { sliceBy: string; include: string; failed: boolean }
  new_loans?: KivaLoan[]
  atheist_list_loaded?: boolean
  backgroundResync?: { state: string }
  background_updated?: number
  secondary_load?: string
  secondary_load_label?: string
  [key: string]: unknown
}

export type NotifyCallback = (message: NotifyMessage) => void

interface KLApiStart {
  batch: number
  pages: number
  loanLengths: number[]
  descrLengths: number[]
  /** When the server built this batch (ms since epoch); older servers omit it. */
  builtAt?: number
}

const LenderLoansState = {
  Unknown: 0,
  Downloading: 1,
  Complete: 2,
} as const

// ---------------------------------------------------------------------------
// QueuedActions  - simple batching helper
// ---------------------------------------------------------------------------

interface QueuedActionsOptions {
  action: (items: any[]) => void
  isReady: () => boolean
  maxQueue: number
  waitFor: number
}

class QueuedActions {
  queue: any[] = []
  private intervalHandle = 0
  private action: (items: any[]) => void = () => {}
  private isReady: () => boolean = () => true
  private maxQueue = 10
  private waitForMs = 5000

  init(options: Partial<QueuedActionsOptions>): this {
    if (options.action) this.action = options.action
    if (options.isReady) this.isReady = options.isReady
    if (options.maxQueue !== undefined) this.maxQueue = options.maxQueue
    if (options.waitFor !== undefined) this.waitForMs = options.waitFor
    this.intervalHandle = window.setInterval(() => this.processQueue(), this.waitForMs)
    return this
  }

  processQueue(): void {
    if (!this.isReady() || !this.queue.length) return
    const batch = this.queue
    this.queue = []
    this.action(batch)
  }

  enqueue(objs: any | any[]): void {
    if (Array.isArray(objs)) {
      this.queue = Array.from(new Set([...this.queue, ...objs]))
    } else {
      this.queue.push(objs)
    }
    if (this.queue.length > this.maxQueue) {
      this.processQueue()
    }
  }

  destroy(): void {
    clearInterval(this.intervalHandle)
  }
}

// ---------------------------------------------------------------------------
// CSV parsing (for Atheist Team spreadsheet)
// ---------------------------------------------------------------------------

function csvToArray(strData: string): string[][] {
  const delimiter = ','
  const pattern = new RegExp(
    '(\\' + delimiter + '|\\r?\\n|\\r|^)' +
    '(?:"([^"]*(?:""[^"]*)*)"|' +
    '([^"\\' + delimiter + '\\r\\n]*))',
    'gi',
  )
  const arrData: string[][] = [[]]
  let matches: RegExpExecArray | null
  while ((matches = pattern.exec(strData))) {
    const matchedDelimiter = matches[1]
    if (matchedDelimiter.length && matchedDelimiter !== delimiter) {
      arrData.push([])
    }
    const value = matches[2] ? matches[2].replace(/""/g, '"') : matches[3]
    arrData[arrData.length - 1].push(value)
  }
  return arrData
}

function csvToPartnerScores(csv: string): Array<Record<string, string>> {
  const arr = csvToArray(csv)
  if (arr.length >= 1) {
    arr[0] = [
      'id', 'X', 'Name', 'Link', 'Country', 'Kiva Status', 'Default Rate',
      'Loans at Risk', 'Kiva Risk Rating (5 best)', 'secularRating',
      'religiousAffiliation', 'commentsOnSecularRating', 'socialRating',
      'commentsOnSocialRating', 'MFI Link', 'By', 'Date', 'reviewComments',
      'P', 'J', 'MFI Name', 'index', 'MFI Name Check',
    ]
  }
  const result: Array<Record<string, string>> = []
  for (let i = 1; i < arr.length; i++) {
    const obj: Record<string, string> = {}
    for (let k = 0; k < arr[0].length && k < arr[i].length; k++) {
      obj[arr[0][k]] = arr[i][k]
    }
    result.push(obj)
  }
  return result
}

// ---------------------------------------------------------------------------
// Loans class
// ---------------------------------------------------------------------------

/**
 * What searches read of a loan's schedule (the repaid-in range, the repayment sorts), as
 * one string, to tell whether a refresh changed it. Not its months: a basket's first
 * refresh brings every loan's months, and that alone moves nothing in a search.
 */
function scheduleKey(loan: KivaLoan): string {
  const ms = (d: unknown) => (d instanceof Date ? d.getTime() : d == null ? '' : String(d))
  return [loan.kls_repaid_in, ms(loan.kls_final_repayment), ms(loan.kls_half_back), loan.kls_half_back_actual, ms(loan.kls_75_back), loan.kls_75_back_actual].join('|')
}

export class Loans {
  // ---- State ----
  startupTime = new Date()
  startDownload = new Date()
  lastPartnerSearchCount = 0
  lastPartnerSearch: Record<string, any> = {}
  lastFiltered: KivaLoan[] = []
  activePartners: Partner[] = []
  loansFromKiva: KivaLoan[] = []
  partnersFromKiva: Partner[] = []
  lenderLoans: Record<string, number[]> = {}
  // A failed lookup also ends in Complete but cannot establish a pre-checkout baseline.
  lenderLoansVerified = false
  allDescriptionsLoaded = false
  isReadyFlag = false
  /** The catalog's first load failed and no catalog has arrived since: no count of it is coming. */
  catalogFailed = false
  lenderLoansMessage = 'Lender ID not set'
  lenderLoansState: (typeof LenderLoansState)[keyof typeof LenderLoansState] = LenderLoansState.Unknown
  indexedLoans: Record<number, KivaLoan> = {}
  baseKivaParams: Record<string, any> = {}
  runningTotals: RunningTotals = { funded_amount: 0, funded_loans: 0, new_loans: 0, expired_loans: 0 }
  backgroundResyncCount = 0
  atheistListProcessed = false
  countries: Array<{ iso_code: string; name: string; region: string }> = []
  secondaryLoadState = ''
  lenderId: string | null = null
  startedAtheistDownload = false

  // ---- Options ----
  /* @internal */ getOptions: () => Record<string, any> = () => ({})
  private options: Record<string, any> = {}

  // ---- Queues ----
  private queueToRefreshActions: QueuedActions
  private queueNewLoanQueryActions: QueuedActions

  // ---- Timers ----
  private updateIntervalMs: number
  private updateIntervalHandle = 0
  private hotLoansIntervalHandle = 0
  private startGettingLoansHandle = 0
  private startGettingLoansTimer = 0
  private repaidInRecalcHandle = 0
  private partnerRefreshHandle = 0
  private catchUpTimer = 0
  private lenderReadTimer = 0
  private descriptionsTimer = 0
  private readonly descriptionsAbort = new AbortController()
  // Once killed, a catalog starts nothing more of its own and keeps no timer: no start-up,
  // resync, catch-up, lender read or partner refresh, and a load, resync or partner read under
  // way stops at its next step. Requests already asked for still finish into a catalog nobody
  // reads, and so does a paged read of Kiva already under way (the catalog's search, a lender's
  // loans): those classes have no way to be stopped.
  private killed = false

  // Order overlapping reads by when the page asked, not by the arrival time or
  // by a server clock. Only a successful answer supersedes an earlier request.
  // Keep the marks through eviction, but never beyond the last pending read.
  private readNumber = 0
  private pendingReads = 0
  private lastReset = 0
  private appliedReads = new Map<number, number>()

  private beginLoanRead(): number {
    this.pendingReads++
    return ++this.readNumber
  }

  private endLoanRead(): void {
    if (--this.pendingReads === 0) this.appliedReads.clear()
  }

  async withLoanRead<T>(run: (read: number) => Promise<T>): Promise<T> {
    const read = this.beginLoanRead()
    try {
      return await run(read)
    } finally {
      this.endLoanRead()
    }
  }

  private currentLoanRead(id: number, read: number): boolean {
    return !this.killed && read >= this.lastReset && read >= (this.appliedReads.get(id) ?? 0)
  }

  acceptLoanRead(id: number, read: number): boolean {
    if (!this.currentLoanRead(id, read)) return false
    if (this.pendingReads) this.appliedReads.set(id, read)
    return true
  }
  // Set once init() starts. A catalog made before that (getKivaLoans before the app's startup
  // effect) is the one startup replaces, and the portfolio reads made through it are kept.
  private initStarted = false
  // Each read of a lender's own loans, so one that finishes after another lender ID was set is
  // dropped instead of being taken for the new lender's.
  private lenderRead = 0

  // ---- Promises for sequencing ----
  private partnerDownloadPromise: Promise<void>
  private resolvePartnerDownload!: () => void
  private loanDownloadPromise: Promise<KivaLoan[]>
  // Resolvers/promises wired in constructor, consumed in async init flow
  _resolveLoanDownload!: (loans: KivaLoan[]) => void
  _rejectLoanDownload!: (reason: any) => void
  _loansProcessedPromise: Promise<void>
  private resolveLoansProcessed!: () => void

  // ---- Event callbacks (replaces Deferred.notify) ----
  private listeners: NotifyCallback[] = []

  constructor(updateInterval = 0) {
    this.updateIntervalMs = updateInterval

    this.queueToRefreshActions = new QueuedActions().init({
      action: (ids: number[]) => this.refreshLoans(ids),
      isReady: () => this.isReady(),
      waitFor: 5000,
    })

    this.queueNewLoanQueryActions = new QueuedActions().init({
      action: (ids: number[]) => this.newLoanNotice(ids),
      isReady: () => this.isReady(),
      waitFor: 2000,
    })

    this.partnerDownloadPromise = new Promise<void>((resolve) => {
      this.resolvePartnerDownload = resolve
    })
    this.loanDownloadPromise = new Promise<KivaLoan[]>((resolve, reject) => {
      this._resolveLoanDownload = resolve
      this._rejectLoanDownload = reject
    })
    this._loansProcessedPromise = new Promise<void>((resolve) => {
      this.resolveLoansProcessed = resolve
    })

    if (this.updateIntervalMs > 0) {
      this.updateIntervalHandle = window.setInterval(
        () => this.backgroundResync(),
        this.updateIntervalMs,
      )
    }
  }

  // ---- Event system (replaces Deferred.notify / .progress) ----

  onNotify(cb: NotifyCallback): () => void {
    this.listeners.push(cb)
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb)
    }
  }

  private notify(message: NotifyMessage): void {
    for (const cb of this.listeners) {
      try {
        cb(message)
      } catch (e) {
        console.error('Loans.notify listener error', e)
        reportProblem(`A catalog listener failed: ${reasonOf(e)}`)
      }
    }
  }

  /**
   * A step that failed and is carried on without: told to the listeners, and to
   * the error collector (src/lib/reportProblem.ts), since nothing on the page
   * throws it.
   */
  private fail(step: string, error: unknown): void {
    reportProblem(`${step} failed: ${reasonOf(error)}`)
    this.notify({ failed: error })
  }

  // ---- Init ----

  async init(
    crit: Partial<Criteria>,
    getOptions: () => Record<string, any>,
    apiOptions?: Record<string, any>,
  ): Promise<void> {
    this.initStarted = true
    if (apiOptions) setAPIOptions(apiOptions)
    crit = { ...crit }
    this.getOptions = getOptions
    this.options = getOptions()

    this.hotLoansIntervalHandle = window.setInterval(
      () => this.checkHotLoans(),
      2 * 60_000,
    )

    this.notify({ loan_load_progress: { done: 0, total: 1, label: 'Fetching Partners...' } })

    let maxRepaymentDate: Date | null = null
    let needSecondary = false
    const baseOptions: Record<string, any> = {
      maxRepaymentTerms: 120,
      maxRepaymentTerms_on: false,
      ...this.options,
    }

    // Wire the loan-download promise to setKivaLoans
    const initialRead = ++this.readNumber
    this.loanDownloadPromise
      .then(async (loans) => {
        if (this.killed || this.isReadyFlag) return
        this.setKivaLoans(loans, true, true, initialRead)
        this.resolveLoansProcessed()
        this.partnerDownloadPromise.then(() => {
          this.notify({ loans_loaded: true, loan_load_progress: { complete: true } })
        })
        // Start background resync shortly after initial load
        await wait(1000)
        this.backgroundResync()
      })
      .catch((e) => {
        this.catalogFailed = !this.isReadyFlag
        this.fail('Loading the catalog', e)
      })

    this.setLender(baseOptions.kiva_lender_id)

    // Count the months left again every six hours: the count changes with the date.
    this.repaidInRecalcHandle = window.setInterval(() => this.recountMonthsLeft(), 6 * 60 * 60_000)

    // ---- Partner loading ----
    const fetchPartnersFromKiva = async () => {
      try {
        await this.getAllPartners()
      } catch {
        // getAllPartners has told the listeners and the error collector.
      }
    }

    const fetchPartnersFromKL = async () => {
      const partners = await req.kl.get('partners')
      this.processPartners(partners)
      const hasAtheistScores = this.partnersFromKiva.some((partner) => !!partner.atheistScore)
      if (hasAtheistScores) {
        this.atheistListProcessed = true
        this.notify({ atheist_list_loaded: true })
      } else if (this.options.mergeAtheistList !== false) {
        await this.getAtheistList()
      }
      // Clear cached partner refs on loans so they re-resolve
      for (const l of this.loansFromKiva) delete (l as any).kl_partner
    }

    /** Try KL for partners, fall back to Kiva if unavailable or option set */
    const fetchPartners = async () => {
      if (this.options.loansFromKiva) {
        return fetchPartnersFromKiva()
      }
      try {
        await fetchPartnersFromKL()
      } catch (e) {
        if (this.killed) return
        cl('KL partner load failed, falling back to Kiva', e)
        reportProblem(`Reading partners from this site failed, so they were read from Kiva: ${reasonOf(e)}`)
        await fetchPartnersFromKiva()
      }
    }

    // ---- Load from Kiva (fallback) ----
    const loadFromKiva = async () => {
      if (this.killed) return
      cl('Loading from Kiva (fallback)...')
      fetchPartners()
      window.clearInterval(this.partnerRefreshHandle)
      this.partnerRefreshHandle = window.setInterval(fetchPartners, 6 * 60 * 60_000)

      if (baseOptions.maxRepaymentTerms_on) {
        const months = parseInt(baseOptions.maxRepaymentTerms, 10)
        maxRepaymentDate = today()
        maxRepaymentDate.setMonth(maxRepaymentDate.getMonth() + months)
        needSecondary = true
      }

      const kivaParams = this.convertCriteriaToKivaParams(crit) ?? {}
      const read = this.beginLoanRead()
      try {
        const searchInstance = new LoansSearch(kivaParams, true, maxRepaymentDate)
        const loans = await searchInstance.start((progress: ProgressEvent) => {
          this.notify({ loan_load_progress: progress })
        })
        if (this.killed) return
        this.setKivaLoans(loans, true, false, read)
        this.notify({ loans_loaded: true })
        mark('kl:catalog:done', { source: 'kiva' })
        this.allDescriptionsLoaded = true
        this.notify({ all_descriptions_loaded: true })

        if (needSecondary) {
          await this.secondaryLoad()
        } else {
          this.resolveLoansProcessed()
        }
      } catch (e) {
        this.catalogFailed = !this.isReadyFlag
        this.fail('Loading the catalog from Kiva', e)
      } finally {
        this.endLoanRead()
      }
    }

    // ---- Load from KL server (fast path) ----
    const loadFromKL = async (klStart: KLApiStart) => {
      cl('Loading from KL server...', klStart)

      if (!klStart.pages) {
        // KL server just restarted and hasn't built its batch yet — fall back
        cl('KL server has no pages ready, falling back to Kiva')
        reportProblem(NO_BATCH_READY)
        return loadFromKiva()
      }

      const { batch, pages, loanLengths, descrLengths } = klStart
      const totalLoanBytes = loanLengths.reduce((a, b) => a + b, 0)

      this.notify({
        loan_load_progress: {
          singlePass: true,
          task: 'details',
          done: 0,
          total: totalLoanBytes,
          title: 'Loading loans from KivaLens.org',
          label: 'Loading loans from KivaLens server...',
        },
      })

      // ---- KL partners + loans in parallel ----
      const partnersPromise = fetchPartners()
      window.clearInterval(this.partnerRefreshHandle)
      this.partnerRefreshHandle = window.setInterval(fetchPartners, 24 * 60 * 60_000)

      const read = this.beginLoanRead()
      try {
        let receivedPages = 0
        const allLoans: KivaLoan[] = []
        // Loans the batch held that this page could not use (one sent without its
        // details, for one). They cost only themselves: the rest of the batch
        // loads, and Kiva is asked for these once it has.
        const leftOutIds: number[] = []
        const leftOut = (loan: unknown) => {
          const id = loan && typeof loan === 'object' ? (loan as { id?: unknown }).id : undefined
          if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) leftOutIds.push(id)
        }

        // Fetch all loan pages in parallel
        const pagePromises = Array.from({ length: pages }, (_, i) => i + 1).map(async (page) => {
          const loans: any[] = await req.kl.get(`loans/${batch}/${page}`)
          return { page, loans }
        })

        for (const pagePromise of pagePromises) {
          const { loans: rawLoans } = await pagePromise
          receivedPages++
          this.notify({
            loan_load_progress: {
              label: `Loading loan packets from KivaLens server ${receivedPages} of ${pages}...`,
            },
          })
          allLoans.push(...ResultProcessors.processLoans(rawLoans, leftOut))
        }
        if (this.killed) return
        // A batch with nothing usable in it is no batch: Kiva has the loans.
        if (!allLoans.length) throw new Error('The server batch held no loan this page could use')

        // Resolve the loan download with all loans
        this.setKivaLoans(allLoans, true, true, read)
        this.resolveLoansProcessed()

        // Fetch incremental updates since this batch
        try {
          const deltaRead = ++this.readNumber
          const sinceLast: KivaLoan[] = await req.kl.get(`since/${batch}`)
          if (sinceLast?.length) this.setKivaLoans(sinceLast, false, false, deltaRead)
        } catch (e) {
          cl('since-batch fetch failed (non-fatal)', e)
          reportProblem(`Reading the loans changed since the batch from this site failed: ${reasonOf(e)}`)
        }

        // Ensure partners are loaded before filtering (filter needs partner IDs)
        await partnersPromise
        if (this.killed) return

        this.notify({ loans_loaded: true, loan_load_progress: { complete: true } })
        mark('kl:catalog:done', { source: 'kl' })

        // The loans left out of the batch, with their details, straight from Kiva:
        // a hundred to a request, and each request on its own, because Kiva
        // refuses a whole request for one id it does not know, and the other
        // loans should not wait on that one.
        for (const ids of chunk(leftOutIds, LEFT_OUT_PER_REQUEST)) void this.newLoanNotice(ids)

        // Catch up from Kiva once the snapshot is five minutes old: at once for
        // one built long ago, later for a fresh one (src/lib/catchUp.ts).
        this.catchUpTimer = window.setTimeout(() => { void this.backgroundResync() }, catchUpDelayMs(klStart.builtAt))
      } catch (e) {
        cl('KL loan load failed, falling back to Kiva', e)
        reportProblem(`Loading the catalog from this site failed, so it was loaded from Kiva: ${reasonOf(e)}`)
        return loadFromKiva()
      } finally {
        this.endLoanRead()
      }

      // ---- KL descriptions / keywords ----
      if (!baseOptions.doNotDownloadDescriptions && descrLengths?.length) {
        this.notify({
          filter_dependency_event: {
            key: LOAN_DESCRIPTIONS_FILTER_DEPENDENCY,
            state: 'started',
          },
        })
        try {
          const descrPages = Array.from({ length: pages }, (_, i) => i + 1)
          const allDescr: Array<{ id: number; t: string[] }> = []
          const { signal } = this.descriptionsAbort
          // Keep at most four pages in flight and honor the global request limit.
          // Promise.all returns page order even when the last request finishes first.
          for (const group of chunk(descrPages, 4)) {
            if (this.killed) return
            const results = await Promise.all(group.map((page) => limiter(() => {
              signal.throwIfAborted()
              return getUrl(`/api/loans/${batch}/keywords/${page}`, { signal })
            })))
            if (this.killed) return
            for (const descriptions of results) allDescr.push(...descriptions)
          }
          // Wait for loans to be processed, then merge descriptions. The pause is a timer kill()
          // clears, and none is set once killed, so a catalog killed at any point before the merge
          // merges nothing and announces nothing.
          await this._loansProcessedPromise
          if (this.killed) return
          await new Promise<void>((resolve) => {
            this.descriptionsTimer = window.setTimeout(resolve, 200)
          })
          if (this.killed) return
          for (const desc of allDescr) {
            const loan = this.getById(desc.id)
            if (loan) {
              loan.kls_use_or_descr_arr = desc.t
            }
          }
          this.allDescriptionsLoaded = true
          this.notify({ all_descriptions_loaded: true })
        } catch (e) {
          this.descriptionsAbort.abort()
          if (this.killed) return
          cl('KL description download failed (non-fatal)', e)
          reportProblem(`Loading loan descriptions from this site failed: ${reasonOf(e)}`)
        } finally {
          this.notify({
            filter_dependency_event: {
              key: LOAN_DESCRIPTIONS_FILTER_DEPENDENCY,
              state: 'done',
            },
          })
        }
      }
    }

    // ---- Fetch KL API start info ----
    const fetchKLApiStart = async (): Promise<KLApiStart | null> => {
      // In production, the server injects this into the HTML
      if ((window as any).kl_api_start) {
        return (window as any).kl_api_start as KLApiStart
      }

      // In development, the local KL dev server serves this at /api/start
      try {
        const response = await fetch('/api/start')
        if (!response.ok) return null
        const data = (await response.json()) as KLApiStart
        cl('Got kl_api_start from local dev server:', data)
        return data
      } catch (e) {
        cl('KL dev server not ready:', e)
      }
      return null
    }

    // ---- Start loading: decide source ----
    this.startDownload = new Date()
    mark('kl:catalog:start')
    let hasStarted = false

    const startGettingLoans = async () => {
      if (hasStarted) {
        clearInterval(this.startGettingLoansHandle)
        return
      }
      hasStarted = true

      // Check user option: force Kiva fallback
      if (this.options.loansFromKiva) {
        cl('User option loansFromKiva is set — loading from Kiva')
        loadFromKiva()
        return
      }

      // Try KL server first
      const klStart = await fetchKLApiStart()
      if (this.killed) return
      if (klStart && klStart.pages > 0) {
        loadFromKL(klStart)
      } else {
        cl('KL server not available or has no data — loading from Kiva')
        reportProblem(NO_BATCH_READY)
        loadFromKiva()
      }
    }

    this.startGettingLoansTimer = window.setTimeout(startGettingLoans, 10)
    this.startGettingLoansHandle = window.setInterval(startGettingLoans, 10_000)
  }

  /**
   * Counts every loan's months left to its final repayment from today, and tells the page
   * when a count changed: a new month moves loans in and out of a "repaid within N months"
   * search. A loan without a schedule keeps no count: 0 would read as "repaid this month".
   */
  recountMonthsLeft(): void {
    let changed = 0
    for (const loan of this.loansFromKiva) {
      if (!loan.kls_final_repayment) continue
      const monthsLeft = monthsUntil(loan.kls_final_repayment)
      if (monthsLeft !== loan.kls_repaid_in) changed++
      loan.kls_repaid_in = monthsLeft
    }
    if (changed && !this.killed) this.notify({ background_updated: changed })
  }

  // ---- GraphQL description + repayment fetch ----

  async fetchDescrAndRepayments(loans: KivaLoan | KivaLoan[]): Promise<void> {
    return this.withLoanRead(read => this.readDetails(loans, read))
  }

  private async readDetails(loans: KivaLoan | KivaLoan[], read: number): Promise<void> {
    const loanArr = Array.isArray(loans) ? loans : [loans]
    const ids = loanArr.map((l) => l.id).join(',')
    let data: { loans?: Array<Partial<KivaLoan> & { id: number; kl_lookup_error?: string }> } | undefined
    try { data = await req.kl.graph(
      `{loans(ids:[${ids}],refresh:${!Array.isArray(loans)}){
        id status loan_amount funded_amount basket_amount planned_expiration_date kl_lookup_error
        description{texts{en}}
        kl_repayments:repayments {date display amount percent}
      }}`,
    ) } catch (error) {
      reportProblem(`Reading loan details from this site failed: ${reasonOf(error)}`)
    }
    const found = new Map((Array.isArray(data?.loans) ? data.loans : []).map(loan => [loan.id, loan]))
    const queue = [...loanArr]
    const failures: unknown[] = []
    let schedulesChanged = 0
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      // A killed catalog's workers take no further loan.
      while (queue.length && !this.killed) {
        const target = queue.shift()!
        if (!this.currentLoanRead(target.id, read)) continue
        const existing = this.getById(target.id) ?? target
        let detail = found.get(existing.id)
        try {
          if (!detail || detail.kl_lookup_error || !['fundraising', 'funded', 'expired', 'unavailable'].includes(detail.status ?? '')) {
            try { detail = await this.getLoanFromKiva(existing.id) }
            catch (error) {
              if (error instanceof HttpStatusError && [404, 410].includes(error.status))
                detail = { id: existing.id, status: 'unavailable' }
              else throw error
            }
          }
          if (detail.id !== existing.id || !['fundraising', 'funded', 'expired', 'unavailable'].includes(detail.status ?? ''))
            throw new Error('Unverified loan details')
          if (!this.currentLoanRead(existing.id, read)) continue
          const before = scheduleKey(existing)
          this.mergeLoanAndNotify(existing, reviveRepaymentFacts(detail), undefined, true, read)
          if (scheduleKey(existing) !== before) schedulesChanged++
        } catch (error) {
          // An ID/timestamp-only recent-funding marker can still explain why a
          // loan closed, even if Kiva is temporarily unable to return its story.
          if (!this.currentLoanRead(existing.id, read)) continue
          const known = found.get(existing.id)
          if (known?.status === 'funded')
            this.mergeLoanAndNotify(existing, { status: 'funded', funded_amount: existing.loan_amount, basket_amount: 0 }, undefined, false, read)
          failures.push(error)
        }
      }
    }))
    // A killed catalog checked nothing, so it announces nothing.
    // One loan's refresh always tells the page; a basket's only when a schedule it holds
    // changed, which can move a loan in or out of a repayment search or along its sort.
    if (!this.killed && (schedulesChanged || (!Array.isArray(loans) && this.currentLoanRead(loans.id, read))))
      this.notify({ background_updated: Array.isArray(loans) ? schedulesChanged : loanArr.length })
    if (failures.length) {
      // Reported here and rethrown, so its callers do not report it again.
      reportProblem(`Checking loan details with Kiva failed: ${reasonOf(failures[0])}`)
      throw new Error('Some loan details could not be verified', { cause: failures[0] })
    }
  }

  // ---- Hot loans ----

  checkHotLoans(): void {
    if (!this.isReady()) return

    const mostPopular = this.filter(
      { loan: { sort: 'popular', limit_results: 20 } } as Partial<Criteria>, false,
    ).map((l) => l.id)

    const aboutToExpire = this.filter(
      { loan: { sort: 'none', expiring_in_days_max: 0.1 } } as Partial<Criteria>, false,
    ).map((l) => l.id)

    const closeToFunded = this.filter(
      { loan: { sort: 'none', still_needed_max: 100 } } as Partial<Criteria>, false,
    ).map((l) => l.id)

    const showing = this.lastFiltered.slice(0, 20).map((l) => l.id)

    const allToCheck = Array.from(new Set([...mostPopular, ...aboutToExpire, ...closeToFunded, ...showing]))
    cl('checkHotLoans', allToCheck)
    this.refreshLoans(allToCheck)
  }

  // ---- Partner filtering ----

  filterPartners(
    c: Partial<Criteria>,
    useCache = false,
    idsOnly = true,
    partnerPool?: Partner[],
  ): any[] {
    if (this.lastPartnerSearchCount > 10) {
      this.lastPartnerSearch = {}
      this.lastPartnerSearchCount = 0
    }

    const partner = (c.partner ?? {}) as Record<string, any>
    const portfolio = (c.portfolio ?? {}) as PortfolioCriteria

    // A search holding a value nested too deeply for JSON.stringify (JSON.parse reads one from
    // a stored search) has no key, and is filtered without the cache.
    let cacheKey: string | null
    try {
      cacheKey = JSON.stringify({
        filterPartnersParams: { idsOnly },
        ...partner,
        balancing: portfolio.pb_partner,
      })
    } catch (error) {
      reportProblem(`Building the partner search cache key failed: ${reasonOf(error)}`)
      cacheKey = null
    }

    if (useCache && cacheKey !== null && this.lastPartnerSearch[cacheKey]) {
      return this.lastPartnerSearch[cacheKey]
    }

    this.lastPartnerSearchCount++

    // Delegates to the shared engine (server/loanFilter.mjs) so RSS feeds
    // generated on the server match this search exactly.
    const matches = sharedFilterPartners(c, {
      loans: this.loansFromKiva,
      activePartners: this.activePartners,
      partnerPool,
      atheistListProcessed: this.atheistListProcessed,
      // Balance by partner from the lender's own figures, as the loan search applies it.
      balancerSlices: this.balancerSlices,
    }) as Partner[]

    const result: any[] = idsOnly ? matches.map((p) => p.id) : matches
    if (cacheKey !== null) this.lastPartnerSearch[cacheKey] = result
    return result
  }

  filterAllPartners(criteria: Partial<PartnerCriteria>): Partner[] {
    if (!this.partnersFromKiva?.length) return []

    const c: Partial<Criteria> = {
      partner: { ...criteria } as any,
      portfolio: {} as PortfolioCriteria,
    }
    const name = (c.partner as any).name
    delete (c.partner as any).name

    let results = this.filterPartners(c, false, false, this.partnersFromKiva) as Partner[]

    if (name && name.trim().length > 0) {
      const terms = name.toUpperCase().match(/(\w+)/g)
      if (terms) {
        results = results.filter((p: Partner) =>
          terms.every((term: string) => (p.kl_name_arr || []).some((w) => w.startsWith(term))),
        )
      }
    }

    return results
  }

  // ---- Loan filtering ----

  filter(
    c: Partial<Criteria>,
    cacheResults = true,
    loansToFilter?: KivaLoan[],
  ): KivaLoan[] {
    if (!this.isReady()) return []

    // Delegates to the shared engine (server/loanFilter.mjs) so RSS feeds
    // generated on the server match this search exactly.
    const filtered = filterLoans(c, this.filterContext(loansToFilter)) as KivaLoan[]

    if (cacheResults) {
      this.lastFiltered = filtered
    }

    return filtered
  }

  /**
   * The loans the search's tests pass, before its result caps (Limit to N per ...,
   * limit_results) and sort: what a count of "what choosing would return" counts
   * through the caps (see resultCaps in server/loanFilter.mjs).
   */
  matching(c: Partial<Criteria>): KivaLoan[] {
    if (!this.isReady()) return []
    return matchingLoans(c, this.filterContext()) as KivaLoan[]
  }

  // ---- Atheist list ----

  async getAtheistList(): Promise<void> {
    if (this.killed || this.startedAtheistDownload || this.atheistListProcessed) return
    this.startedAtheistDownload = true

    try {
      const csv: string = await (req as any).gdocs?.atheist?.get?.()
      if (!csv) return
      const mfis = csvToPartnerScores(csv)
      for (const mfi of mfis) {
        const partner = this.getPartner(parseInt(mfi.id, 10))
        if (partner) {
          partner.atheistScore = {
            secularRating: parseInt(mfi.secularRating, 10),
            religiousAffiliation: mfi.religiousAffiliation,
            commentsOnSecularRating: mfi.commentsOnSecularRating,
            socialRating: parseInt(mfi.socialRating, 10),
            commentsOnSocialRating: mfi.commentsOnSocialRating,
            reviewComments: mfi.reviewComments,
          }
        }
      }
      processPartnerReligions(this.partnersFromKiva)
      this.atheistListProcessed = true
      this.notify({ atheist_list_loaded: true })
    } catch (e) {
      cl(`failed to retrieve Atheist list: ${e}`)
    }
  }

  // ---- Criteria conversion ----

  convertCriteriaToKivaParams(_crit: Partial<Criteria>): Record<string, any> | null {
    return null
  }

  setBaseKivaParams(params: Record<string, any>): void {
    this.baseKivaParams = params
  }

  // ---- Loan data merging ----

  mergeExtraLoanData(data: { id: number; [key: string]: any }): void {
    const loan = this.getById(data.id)
    if (loan && !this.killed) {
      if (data.status !== undefined) this.mergeLoanAndNotify(loan, data)
      else Object.assign(loan, data)
    }
  }

  setKivaLoans(loans: KivaLoan[], reset = true, trustNoDupes = false, read = ++this.readNumber): void {
    if (!loans.length || this.killed || read < this.lastReset) return
    if (!(loans[0] as any)?.kl_processed) {
      // Only the loans that could be processed go in (ResultProcessors.processLoans).
      loans = ResultProcessors.processLoans(loans)
      if (!loans.length) return
    }

    if (reset) {
      // A newer per-loan check can finish while an older full list is in flight.
      // Retain its object even if the list omitted it. Never reinsert a pruned one.
      if (this.appliedReads.size) {
        const retained = this.loansFromKiva.filter(l => !this.currentLoanRead(l.id, read))
        loans = loans.filter(l => this.currentLoanRead(l.id, read)).concat(retained)
      }
      this.lastReset = read
      this.loansFromKiva = []
      this.indexedLoans = {}
    }

    if (reset && trustNoDupes) {
      this.loansFromKiva = loans
      for (const loan of loans) {
        this.indexedLoans[loan.id] = loan
      }
    } else {
      for (const loan of loans) {
        if (!this.hasLoan(loan.id)) {
          if (!reset && !this.acceptLoanRead(loan.id, read)) continue
          this.loansFromKiva.push(loan)
          this.indexedLoans[loan.id] = loan
        } else {
          this.mergeLoanAndNotify(this.getById(loan.id)!, loan, undefined, false, read)
        }
      }
    }

    this.isReadyFlag = true
    this.catalogFailed = false
  }

  // ---- Teardown ----

  kill(): void {
    this.killed = true
    this.descriptionsAbort.abort()
    clearInterval(this.updateIntervalHandle)
    clearInterval(this.hotLoansIntervalHandle)
    clearInterval(this.startGettingLoansHandle)
    clearTimeout(this.startGettingLoansTimer)
    clearInterval(this.repaidInRecalcHandle)
    clearInterval(this.partnerRefreshHandle)
    clearTimeout(this.catchUpTimer)
    clearTimeout(this.lenderReadTimer)
    clearTimeout(this.descriptionsTimer)
    this.queueToRefreshActions.destroy()
    this.queueNewLoanQueryActions.destroy()
  }

  // ---- Query helpers ----

  isReady(): boolean {
    return this.isReadyFlag
  }

  getById(id: number): KivaLoan | undefined {
    return this.indexedLoans[id]
  }

  hasLoan(id: number): boolean {
    return this.indexedLoans[id] !== undefined
  }

  getPartner(id: number): Partner | undefined {
    return this.partnersFromKiva.find((p) => p.id === id)
  }

  async fetchLender(lenderId: string): Promise<any> {
    return req.kiva.api.lender(lenderId)
  }

  /**
   * What every filter of this lender's search is given (the shared engine's ctx):
   * the loans and partners, the lender's own loans for "exclude loans I've made",
   * and their portfolio distribution for the balancers.
   */
  filterContext(loans?: KivaLoan[]): FilterContext {
    return {
      loans: loans || this.loansFromKiva,
      activePartners: this.activePartners,
      atheistListProcessed: this.atheistListProcessed,
      lenderId: this.lenderId,
      lenderLoans: this.lenderLoans,
      balancerSlices: this.balancerSlices,
    }
  }

  // ---- The lender's portfolio distribution (portfolio balancers) ----
  //
  // One copy, kept an hour, serves the filter, the Portfolio tab, Stats and the
  // basket. Each entry can hold ~1000 slices, so the COUNT of entries is bounded
  // too; a Map keeps insertion order, so the first key is the least recently used.
  private balancerData = new Map<string, { at: number; value: BalancerResult }>()
  private balancerLoads = new Map<string, Promise<BalancerResult>>()
  private balancerFailed = new Set<string>()

  private balancerKey(sliceBy: string, include: string, lenderId = this.lenderId): string {
    return `${lenderId}|${sliceBy}|${include}`
  }

  /**
   * One slice's distribution for the filter: the copy on hand when it is fresh.
   * Otherwise it is read, once, after the filter that asked has finished (never
   * inside it, which may be a render), and the search is filtered again when it
   * arrives (balancer_data_event). A stale copy stands in while it is re-read.
   * A slice Kiva would not return is not asked for again until retryBalancerData.
   */
  balancerSlices = (sliceBy: string, include: string): BalancerSlice[] | null => {
    if (!this.lenderId) return null
    const key = this.balancerKey(sliceBy, include)
    const held = this.balancerData.get(key)
    if (held && Date.now() - held.at < BALANCER_TTL_MS) return held.value.slices
    this.readBalancerSoon(sliceBy, include)
    return held?.value.slices ?? null
  }

  /** Reads a slice after the current work (never inside a filter, which may be a render), unless refused or underway. */
  private readBalancerSoon(sliceBy: string, include: string): void {
    const key = this.balancerKey(sliceBy, include)
    if (!this.balancerFailed.has(key) && !this.balancerLoads.has(key)) {
      queueMicrotask(() => { if (!this.killed) void this.loadBalancerData(sliceBy, include).catch(() => {}) })
    }
  }

  /**
   * A slice this lender's filter will have but does not yet: never read, or being
   * read. A held copy (even a stale one standing in), no lender ID and a slice Kiva
   * would not return are all settled: a count made now is what the search gives.
   */
  balancerPending = (sliceBy: string, include: string): boolean => {
    if (!this.lenderId) return false
    const key = this.balancerKey(sliceBy, include)
    return !this.balancerData.has(key) && !this.balancerFailed.has(key)
  }

  /**
   * A slice this lender's filter has as Kiva has it now: read within the hour, one
   * Kiva would not return, or no lender ID. Stricter than !balancerPending: a stale
   * copy standing in while it is read again is not settled, because a count made with
   * it can change when the new copy arrives. For a count the lender acts on at once
   * (the MFI Only dialog); lists that count again on arrival use balancerPending.
   * A slice found not settled is read again here too, so "not settled" always has a
   * read underway whose arrival (or failure) is announced: the copy can go stale after
   * a filter used it, when that filter asked for nothing.
   */
  balancerSettled = (sliceBy: string, include: string): boolean => {
    if (!this.lenderId) return true
    const key = this.balancerKey(sliceBy, include)
    if (this.balancerFailed.has(key)) return true
    const held = this.balancerData.get(key)
    if (held && Date.now() - held.at < BALANCER_TTL_MS) return true
    this.readBalancerSoon(sliceBy, include)
    return false
  }

  /** Kiva would not return this slice when last asked (until something reads it again). */
  balancerRefused = (sliceBy: string, include: string): boolean =>
    !!this.lenderId && this.balancerFailed.has(this.balancerKey(sliceBy, include))

  /** When the held copy of a slice goes stale (ms since the epoch), or null with none held. */
  balancerExpiresAt = (sliceBy: string, include: string): number | null => {
    if (!this.lenderId) return null
    const held = this.balancerData.get(this.balancerKey(sliceBy, include))
    return held ? held.at + BALANCER_TTL_MS : null
  }

  /**
   * The lender's distribution by one slice, read from Kiva once an hour at most, one request at a time.
   * `lenderId` names the lender when the caller knows it before this catalog does: a page opened
   * directly reads in its own effects, which run before the app's startup effect tells the catalog
   * who the lender is (useKivaLensInit). Reading for nobody there would answer "no loans" for good.
   */
  loadBalancerData(sliceBy: string, include: string, lenderId = this.lenderId): Promise<BalancerResult> {
    if (!lenderId) return Promise.resolve({ slices: [], total_sum: 0 })
    const key = this.balancerKey(sliceBy, include, lenderId)
    const held = this.balancerData.get(key)
    if (held && Date.now() - held.at < BALANCER_TTL_MS) {
      // Most recently used: move it to the end.
      this.balancerData.delete(key)
      this.balancerData.set(key, held)
      return Promise.resolve(held.value)
    }
    const pending = this.balancerLoads.get(key)
    if (pending) return pending

    const dependency = balancerDependency(lenderId, sliceBy, include)
    this.notify({ filter_dependency_event: { key: dependency, state: 'started' } })
    const load = this.fetchSuperGraphData({
      sliceBy,
      include,
      measure: 'count',
      subject_id: lenderId,
      type: 'lender',
      granularity: 'cumulative',
    })
      .then((raw: { data?: Array<{ name: string; value: string }>; lookup?: Record<string, string>; last_updated?: string }) => {
        const data = raw?.data ?? []
        const total = data.reduce((sum, d) => sum + parseInt(d.value, 10), 0)
        const value: BalancerResult = {
          slices: data.map((d) => ({
            id: d.name,
            name: raw.lookup?.[d.name] ?? d.name,
            value: parseInt(d.value, 10),
            percent: total ? (parseInt(d.value, 10) * 100) / total : 0,
          })),
          total_sum: total,
          last_updated: raw?.last_updated,
        }
        this.balancerData.delete(key)
        this.balancerData.set(key, { at: Date.now(), value })
        while (this.balancerData.size > BALANCER_CACHE_MAX) {
          const oldest = this.balancerData.keys().next().value
          if (oldest === undefined) break
          this.balancerData.delete(oldest)
        }
        this.balancerFailed.delete(key)
        return value
      })
      .catch((e) => {
        this.balancerFailed.add(key)
        reportProblem(`Reading portfolio figures from Kiva failed: ${reasonOf(e)}`)
        throw e
      })
      .finally(() => {
        this.balancerLoads.delete(key)
        this.notify({ filter_dependency_event: { key: dependency, state: 'done' } })
        // What was filtered while this was missing is filtered again; a read for a
        // lender who has since been replaced changes nothing.
        if (lenderId === this.lenderId) {
          this.notify({ balancer_data_event: { sliceBy, include, failed: this.balancerFailed.has(key) } })
        }
      })
    this.balancerLoads.set(key, load)
    return load
  }

  /**
   * Takes over the portfolio figures `from` holds or is reading. createKivaLoans hands them on
   * from the catalog a page made before the app's startup effect (Stats reads in its own
   * effects, which run first): without this the search read the same slices again, and a read
   * that failed the second time left the search saying Kiva did not return what Stats showed.
   * Figures are kept per lender, so another lender's are never taken for this one's.
   */
  adoptBalancerReads(from: Loans): void {
    for (const [key, held] of from.balancerData) if (!this.balancerData.has(key)) this.balancerData.set(key, held)
    for (const key of from.balancerFailed) if (!this.balancerData.has(key)) this.balancerFailed.add(key)
    for (const [key, load] of from.balancerLoads) {
      if (this.balancerData.has(key) || this.balancerLoads.has(key)) continue
      const [lenderId, sliceBy, include] = key.split('|')
      // The read already reports its own failure (loadBalancerData); this only keeps the books.
      const adopted = load
        .then((value) => {
          this.balancerData.set(key, { at: Date.now(), value })
          this.balancerFailed.delete(key)
          return value
        })
        .catch((e) => {
          this.balancerFailed.add(key)
          throw e
        })
        .finally(() => {
          this.balancerLoads.delete(key)
          if (this.killed) return
          // Its start was before anyone listened; the app registers it (balancerReadsUnderWay).
          this.notify({ filter_dependency_event: { key: balancerDependency(lenderId, sliceBy, include), state: 'done' } })
          if (lenderId === this.lenderId) {
            this.notify({ balancer_data_event: { sliceBy, include, failed: this.balancerFailed.has(key) } })
          }
        })
      adopted.catch(() => {})
      this.balancerLoads.set(key, adopted)
    }
  }

  /** The waits for portfolio reads under way, as filter_dependency_event names them: those it took over started before anyone listened. */
  balancerReadsUnderWay(): string[] {
    return [...this.balancerLoads.keys()].map((key) => {
      const [lenderId, sliceBy, include] = key.split('|')
      return balancerDependency(lenderId, sliceBy, include)
    })
  }

  /** Whether init() has started: until then this is a catalog the app's startup will replace. */
  hasStarted(): boolean {
    return this.initStarted
  }

  isKilled(): boolean {
    return this.killed
  }

  /**
   * Slices of the current lender's portfolio that Kiva would not return and that
   * have no earlier copy standing in: a balancer on one of them is not applied.
   */
  balancerFailures(): Array<{ sliceBy: string; include: string }> {
    const prefix = `${this.lenderId}|`
    return [...this.balancerFailed]
      .filter((key) => key.startsWith(prefix) && !this.balancerData.has(key))
      .map((key) => {
        const [, sliceBy, include] = key.split('|')
        return { sliceBy, include }
      })
  }

  /** Whether a copy of this slice is on hand, fresh or not; asks Kiva for nothing. */
  hasBalancerData(sliceBy: string, include: string): boolean {
    return !!this.lenderId && this.balancerData.has(this.balancerKey(sliceBy, include))
  }

  /** Try Kiva again for every slice it would not return; the next filter asks for them. */
  retryBalancerData(): void {
    this.balancerFailed.clear()
  }

  async fetchSuperGraphData(params: Record<string, string>): Promise<any> {
    const qs = new URLSearchParams(params).toString()
    return getUrl(
      `${location.protocol}//${location.host}/proxy/kiva/ajax/getSuperGraphData?${qs}`,
      { parseJSON: true, includeRequestedWith: true }
    )
  }

  // ---- Kiva search ----

  async searchKiva(kivaParams?: Record<string, any> | null, maxRepaymentDate?: Date | null): Promise<void> {
    const read = this.beginLoanRead()
    const params = kivaParams || this.baseKivaParams
    try {
      const searchInstance = new LoansSearch(params, true, maxRepaymentDate ?? undefined)
      const loans = await searchInstance.start()
      this.setKivaLoans(loans, true, false, read)
    } catch (e) {
      this.fail('Searching Kiva', e)
    } finally {
      this.endLoanRead()
    }
  }

  // ---- Partner loading ----

  processPartners(partners: Partner[]): void {
    cl('processPartners()')

    for (const newP of partners) {
      const existing = this.getPartner(newP.id)
      if (existing) {
        Object.assign(existing, newP)
      } else {
        this.partnersFromKiva.push(newP)
      }
    }

    this.activePartners = partners.filter((p) => p.status === 'active')

    for (const p of this.partnersFromKiva) {
      p.kl_name_arr = p.name ? p.name.toUpperCase().match(/(\w+)/g) ?? [] : []
    }

    processPartnerReligions(this.partnersFromKiva)

    // Gather all country objects from active partners, flatten and dedupe
    const allCountries = this.activePartners.flatMap((p) => p.countries ?? [])
    this.countries = distinct(
      allCountries,
      (a, b) => a.iso_code === b.iso_code,
    ).slice().sort((a, b) => a.name.localeCompare(b.name))

    this.resolvePartnerDownload()
  }

  async getAllPartners(): Promise<void> {
    try {
      const searchInstance = new Partners()
      const partners = await searchInstance.start()
      this.processPartners(partners as Partner[])
      await this.getAtheistList()
    } catch (e) {
      this.fail('Reading partners from Kiva', e)
      throw e
    }
  }

  // ---- Lender ----

  // Re-fetch the lender's currently-supported fundraising loans from Kiva's
  // public lenders/{id}/loans.json. Used both for portfolio exclusion and to
  // confirm (T1.1) which checked-out loans actually went through.
  async refreshLenderFundraisingLoans(expectedLender?: string): Promise<number[]> {
    const id = this.lenderId
    if (!id || (expectedLender && expectedLender !== id)) return []
    const ids = await new LenderFundraisingLoans(id).ids()
    if (id === this.lenderId) {
      this.lenderLoans[id] = ids
      this.lenderLoansVerified = true
    }
    return ids
  }

  setLender(lenderId?: string | null): void {
    const reading = this.lenderLoansState === LenderLoansState.Downloading
    if (!lenderId) {
      this.lenderLoansVerified = false
      this.lenderRead++
      clearTimeout(this.lenderReadTimer)
      this.lenderId = ''
      this.lenderLoansMessage = 'Lender ID not set'
      this.lenderLoansState = LenderLoansState.Unknown
      // A read under way will not be finished now, so the page stops waiting on it.
      if (reading) this.notify({ lender_loans_event: 'done' })
      return
    }
    // The same lender is already being read: one read is enough. Another lender is read anew.
    if (reading && lenderId === this.lenderId) return
    this.lenderLoansVerified = false
    this.lenderId = lenderId
    if (!this.lenderLoans) this.lenderLoans = {}
    this.lenderLoans[lenderId] = []
    const read = ++this.lenderRead
    const current = () => !this.killed && read === this.lenderRead

    this.lenderLoansMessage = `Loading fundraising loans for ${this.lenderId} (Please wait...)`
    this.lenderLoansState = LenderLoansState.Downloading
    this.notify({ lender_loans_event: 'started' })

    const processIds = (ids: number[]) => {
      this.lenderLoansVerified = true
      this.lenderLoans[lenderId] = ids
      this.lenderLoansMessage = `Fundraising loans for ${lenderId} found: ${ids.length}`
      this.lenderLoansState = LenderLoansState.Complete
      this.notify({ lender_loans_event: 'done' })
      cl('LENDER LOAN IDS:', ids)
    }

    const markFailed = () => {
      this.lenderLoansVerified = false
      this.lenderLoans[lenderId] = []
      this.lenderLoansMessage =
        `Something went wrong when searching for loans for ${lenderId}. ` +
        'Cannot exclude loans you\'ve made. If problem persists, go to Options ' +
        'and instruct KivaLens to download your loans directly from Kiva.'
      this.lenderLoansState = LenderLoansState.Complete
      this.notify({ lender_loans_event: 'done' })
    }

    clearTimeout(this.lenderReadTimer)
    this.lenderReadTimer = window.setTimeout(async () => {
      try {
        const lfl = new LenderFundraisingLoans(lenderId)
        const ids = await (lfl as any).ids()
        if (current()) processIds(ids)
      } catch (e) {
        // Reported even when another lender has been set since: the failure was real.
        reportProblem(`Reading the lender's own loans from Kiva failed: ${reasonOf(e)}`)
        if (current()) markFailed()
      }
    }, 500)
  }

  // ---- Single-loan refresh ----

  async refreshLoan(loan: KivaLoan): Promise<KivaLoan> {
    return this.withLoanRead(async read => {
      const freshLoan = await this.getLoanFromKiva(loan.id)
      const current = this.getById(loan.id) ?? loan
      this.mergeLoanAndNotify(current, freshLoan, undefined, false, read)
      return current
    })
  }

  /**
   * CRITICAL: After merging dynamic fields, recalculate computed fields
   * (fix for stale kl_still_needed after sync).
   */
  mergeLoanAndNotify(existing: KivaLoan, refreshed: Partial<KivaLoan>, extra?: Partial<KivaLoan>, authoritative = false, read = ++this.readNumber): void {
    if (!this.acceptLoanRead(existing.id, read)) return
    if (existing.status === 'fundraising') {
      if (existing.funded_amount !== refreshed.funded_amount && refreshed.funded_amount !== undefined) {
        this.runningTotals.funded_amount += refreshed.funded_amount - existing.funded_amount
        existing.kl_dynamicFieldChange = Date.now()
      }
    }
    const oldStatus = existing.status

    // Only merge funded_amount upward to avoid race conditions with data-stream updates
    if (!authoritative && refreshed.funded_amount !== undefined && refreshed.funded_amount < existing.funded_amount) {
      const { funded_amount: _, ...rest } = refreshed
      Object.assign(existing, rest, extra ?? {})
    } else {
      Object.assign(existing, refreshed, extra ?? {})
    }

    // Recalculate computed fields that depend on the dynamic fields we just merged
    existing.kl_still_needed = Math.max(
      existing.loan_amount - existing.funded_amount,
      0,
    )
    existing.kl_percent_funded =
      (100 * (existing.funded_amount + existing.basket_amount)) / existing.loan_amount

    if (oldStatus === 'fundraising' && refreshed.status !== 'fundraising' && refreshed.status !== undefined) {
      if (refreshed.status === 'funded' || refreshed.status === 'in_repayment') {
        this.runningTotals.funded_loans++
      }
      if (refreshed.status === 'expired') {
        this.runningTotals.expired_loans++
      }
      existing.kl_dynamicFieldChange = Date.now()
      this.notify({ loan_not_fundraising: existing })
    }

    this.notify({ running_totals_change: this.runningTotals })
    this.notify({ loan_updated: existing })
  }

  // ---- Fetch single loan from Kiva API ----

  async getLoanFromKiva(id: number): Promise<KivaLoan> {
    const [loan] = await Promise.all([
      (req.kiva as any).api.loan(id),
      this.partnerDownloadPromise,
    ])
    return loan
  }

  // Fetch loans by id straight from Kiva (with their current status), without
  // mutating the local dataset or running totals. Used to reconcile orphaned
  // basket ids whose loan data has dropped out of the fundraising set.
  async fetchLoansByIds(ids: number[]): Promise<KivaLoan[]> {
    if (!ids.length) return []
    return (await new LoanBatch(ids).start()) as KivaLoan[]
  }

  // ---- Batch refresh ----

  async refreshLoans(loanIdArr: number[]): Promise<void> {
    if (!loanIdArr.length) return
    const read = this.beginLoanRead()
    try {
      const batchInstance = new LoanBatch(loanIdArr)
      const loans = await batchInstance.start()
      const newLoans: KivaLoan[] = []
      let schedulesChanged = 0
      for (const loan of loans as KivaLoan[]) {
        if (!this.currentLoanRead(loan.id, read)) continue
        const existing = this.indexedLoans[loan.id]
        if (existing) {
          const before = scheduleKey(existing)
          this.mergeLoanAndNotify(existing, loan, undefined, false, read)
          if (scheduleKey(existing) !== before) schedulesChanged++
        } else {
          this.runningTotals.funded_amount += 25
          this.notify({ running_totals_change: this.runningTotals })
          newLoans.push(loan)
        }
      }
      if (newLoans.length) {
        this.setKivaLoans(newLoans, false, false, read)
      }
      // A changed schedule can move a loan in or out of a repayment search or along its sort.
      if (schedulesChanged && !this.killed) this.notify({ background_updated: schedulesChanged })
    } catch (e) {
      this.fail('Refreshing loans from Kiva', e)
    } finally {
      this.endLoanRead()
    }
  }

  // ---- Queue helpers ----

  queueToRefresh(loanIdArr: number[]): void {
    this.queueToRefreshActions.enqueue(loanIdArr)
  }

  queueNewLoanNotice(id: number): void {
    this.queueNewLoanQueryActions.enqueue(id)
  }

  // ---- New loan notice ----

  async newLoanNotice(idArr: number[]): Promise<void> {
    if (!this.isReady() || !idArr.length) return
    const read = this.beginLoanRead()
    try {
      const batchInstance = new LoanBatch(idArr)
      const raw = await batchInstance.start()
      const loans = (raw as KivaLoan[]).filter((l) => l.status === 'fundraising' && this.currentLoanRead(l.id, read))
      if (!loans.length) return

      cl('newLoanNotice:', loans)
      try {
        this.runningTotals.new_loans += loans.filter(
          (l) => l.kl_posted_date && l.kl_posted_date > this.startupTime,
        ).length
      } catch (e) {
        console.log('BAD DATE:', this.startupTime, (e as Error).message)
      }
      // In the catalog first, then announced: whoever hears new_loans reads the
      // catalog, and would not find loans that were only on their way in.
      this.setKivaLoans(loans, false, false, read)
      this.notify({ new_loans: loans })
      this.notify({ running_totals_change: this.runningTotals })
    } catch (e) {
      this.fail('Fetching new loans from Kiva', e)
    } finally {
      this.endLoanRead()
    }
  }

  // ---- Secondary load (stage 2 for repayment-term-limited downloads) ----

  async secondaryLoad(): Promise<void> {
    this.secondaryLoadState = 'started'
    this.notify({ secondary_load: 'started' })

    try {
      const searchInstance = new LoansSearch({ ids_only: 'true' }, false)
      const allIds: number[] = await searchInstance.start()
      if (this.killed) return
      const newIds = allIds.filter((id) => !this.hasLoan(id))
      await this.newLoanNotice(newIds)
      this.secondaryLoadState = ''
      this.resolveLoansProcessed()
      this.notify({ secondary_load: 'complete' })
    } catch (e) {
      this.fail('Loading the rest of the catalog from Kiva', e)
    }
  }

  // ---- Background resync ----

  async backgroundResync(shouldNotify = false): Promise<void> {
    // The catch-up after a load and the resync interval both come here.
    if (this.killed) return
    const read = this.beginLoanRead()
    this.backgroundResyncCount++
    const resyncNum = this.backgroundResyncCount

    if (shouldNotify) this.notify({ backgroundResync: { state: 'started' } })
    mark('kl:resync:start')

    try {
      const searchInstance = new LoansSearch(this.baseKivaParams, false)
      const loans: KivaLoan[] = await searchInstance.start()
      if (this.killed) return

      let loansUpdated = 0
      const loansAdded: number[] = []

      for (const loan of loans) {
        if (!this.currentLoanRead(loan.id, read)) continue
        const existing = this.indexedLoans[loan.id]
        if (existing) {
          if (
            existing.status !== loan.status ||
            existing.basket_amount !== loan.basket_amount ||
            existing.funded_amount !== loan.funded_amount
          ) {
            loansUpdated++
          }
          this.mergeLoanAndNotify(existing, loan, { kl_background_resync: resyncNum } as any, false, read)
        } else {
          loansAdded.push(loan.id)
        }
      }

      cl('LOANS UPDATED:', loansUpdated)
      if (loansUpdated > 0) this.notify({ background_updated: loansUpdated })

      // Find loans that are still fundraising but weren't in the resync results
      const miaLoanIds = this.loansFromKiva
        .filter((l) => this.currentLoanRead(l.id, read) && l.status === 'fundraising' && (l as any).kl_background_resync !== resyncNum)
        .map((l) => l.id)

      // Refresh the missing loans
      this.refreshLoans(miaLoanIds)

      // Fetch full details for newly discovered loans
      this.newLoanNotice(loansAdded)
      mark('kl:resync:done')

      if (shouldNotify) this.notify({ backgroundResync: { state: 'done' } })
    } catch (e) {
      this.fail('Catching up from Kiva', e)
    } finally {
      this.endLoanRead()
    }
  }

  /**
   * Evict loans that are no longer fundraising from the in-memory dataset so a
   * long-lived tab doesn't accumulate every loan ever seen. The resync paths only
   * ever APPENDED, so funded/expired loans piled up with their full descriptions +
   * repayment arrays — a slow client memory leak that climbs over hours toward GBs.
   * `keepIds` (the current basket) are preserved so getById still resolves them;
   * the store separately prunes funded loans from the basket. Returns count evicted.
   */
  pruneNonFundraising(keepIds: number[] = []): number {
    const keep = new Set(keepIds)
    const before = this.loansFromKiva.length
    const next = this.loansFromKiva.filter(
      (l) => l.status === 'fundraising' || keep.has(l.id),
    )
    if (next.length === before) return 0
    this.loansFromKiva = next
    const idx: Record<number, KivaLoan> = {}
    for (const l of next) idx[l.id] = l
    this.indexedLoans = idx
    return before - next.length
  }
}

// ---------------------------------------------------------------------------
// Sorting helper (extracted from filter's inner function)
// ---------------------------------------------------------------------------

// sortLoans lives in the shared filter engine (server/loanFilter.mjs); re-exported
// here to keep the import path stable for the client and its test.
export { sortLoans } from '../../server/loanFilter.mjs'

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let _instance: Loans | null = null

function exposeForDebugging(instance: Loans) {
  // The original app exposed the singleton as window.kivaloans.
  ;(window as unknown as { kivaloans: Loans }).kivaloans = instance
}

export function getKivaLoans(): Loans {
  if (!_instance) {
    _instance = new Loans()
    exposeForDebugging(_instance)
  }
  return _instance
}

export function createKivaLoans(updateInterval?: number): Loans {
  const previous = _instance
  _instance = new Loans(updateInterval)
  // A catalog made before startup (a page's own effects run before the app's) and never
  // started hands on the lender's portfolio figures it read; a running one hands on nothing.
  if (previous && !previous.isKilled() && !previous.hasStarted()) _instance.adoptBalancerReads(previous)
  previous?.kill()
  exposeForDebugging(_instance)
  return _instance
}

// Re-export dependencies that the old module exported
export { LoansSearch, ResultProcessors, LoanBatch, setAPIOptions, req }
