/**
 * translations.mjs — a loan's story is translated once into each language, for
 * every reader, and kept only while the loan raises money.
 *
 * A translation is stored (runtime.mjs `translations`: Redis on the Node server,
 * so every dyno reads what any dyno made and a restart keeps it) under the loan
 * and the language, with a hash of the English it was made from. A reader gets
 * the stored text when that hash is the hash of the story as Kiva has it now; an
 * edited story has another hash, so it is translated again and replaces the old.
 *
 * Requests that arrive while a translation is being made share it: in one process
 * they wait on the same promise, and across processes the store's claim lets one
 * translate while the others read its result. Only the request that makes the
 * call is counted against its client's limit and the budget. Nothing a failed or
 * cut-off translation produced is stored, so the next request tries again.
 *
 * A loan's translations, every language, go when it stops raising money:
 *   - at once, when this server sees Kiva report it funded, expired, gone or in
 *     any other state but fundraising (forgetLoans, from loanLifecycle's lookups),
 *     and a translation still under way then is not stored (CLOSED_HOLD_MS);
 *   - at the latest when the next batch is published without it, which is every
 *     REFRESH_INTERVAL_MS (sweepTranslations, run on each publish), and on a timer
 *     that asks Kiva about the cached loans when no batch has been published lately;
 *   - and in any case one day past its planned expiration (or past its writing,
 *     for a loan Kiva still lists after that date), which the store holds as each
 *     entry's own expiry, so the text goes even if every sweep is missed.
 */
import crypto from 'node:crypto'
import { translations as store } from './runtime.mjs'

const DAY_MS = 24 * 60 * 60_000

/**
 * How long a translation may be kept past the loan's planned expiration, and past
 * its writing for a loan still listed after that date: a sweep removes it as soon
 * as Kiva stops listing the loan, so the day only bounds what a missed sweep leaves.
 */
const GRACE_MS = DAY_MS
/**
 * For a loan whose planned expiration is missing or unreadable. Kiva's own
 * fundraising windows are weeks long; provisional, as no recorded loan lacks one.
 */
const UNDATED_KEEP_MS = 45 * DAY_MS
/** A planned expiration further out than this is not trusted to keep text longer. */
const MAX_KEEP_MS = 90 * DAY_MS

/**
 * How many translations the store holds before the oldest are dropped. Room for
 * every fundraising loan (about 4,000) in most of a language, or a few hundred in
 * all eight; at roughly 1–2 KB each, deflated, about 6 MB of the 30 MB Redis plan
 * that also holds the warm-start snapshot. Provisional: set by
 * TRANSLATE_CACHE_MAX_ENTRIES once real use says otherwise.
 */
export const MAX_ENTRIES = positiveInt(process.env.TRANSLATE_CACHE_MAX_ENTRIES, 3000)

/**
 * How long a process may hold a translation before others stop waiting for it:
 * well past the one provider call it makes (aiChat's translate gives it 25 s, no
 * retry), so a slow translation is not made twice.
 */
export const CLAIM_MS = 120_000
/**
 * How long a request waits for another process's translation: Heroku's router
 * ends a request that has sent nothing in 30 s, so waiting longer helps no one.
 */
const FOLLOW_MS = 29_000
const FOLLOW_POLL_MS = 250
/**
 * How long a loan Kiva reported closed refuses new translations: longer than any
 * translation under way when it closed, and short enough that a loan whose funding
 * Kiva reverses is translated and kept again the next day.
 */
export const CLOSED_HOLD_MS = DAY_MS
/**
 * How long a failed attempt stays marked for the processes that waited on it, so
 * they report the failure rather than each making an attempt of its own. The next
 * request after that tries again.
 */
const FAILED_MARK_MS = 5_000

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

/** The hash a stored translation is matched on: the English exactly as translated. */
export function sourceHash(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 32)
}

/** When a loan's translations go by themselves (ms since the epoch). */
export function keepUntil(loan, now = Date.now()) {
  const planned = Date.parse(loan?.planned_expiration_date ?? '')
  const end = Number.isFinite(planned) ? planned + GRACE_MS : now + UNDATED_KEEP_MS
  return Math.min(Math.max(end, now + GRACE_MS), now + MAX_KEEP_MS)
}

/** A translation that could not be had; `code` is what the route answers with. */
export class TranslationFailed extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** A request turned away before its translation was started (a limit, the budget). */
export class TranslationRefused extends Error {
  constructor(status, code, headers = {}) {
    super(code)
    this.status = status
    this.code = code
    this.headers = headers
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Translations this process is making, by slot. A request that finds its slot
// here waits for that one instead of starting another.
const making = new Map()

async function stored(loanId, lang, hash) {
  try {
    const entry = await store.get(loanId, lang)
    return entry?.hash === hash ? entry.text : null
  } catch {
    return null
  }
}

/** The kept translation of exactly this story, or null. */
export function storedTranslation(loanId, lang, source) {
  return stored(loanId, lang, sourceHash(source))
}

/**
 * The loan's story in `lang`, as `{ text, made }`: `made` is true only for the
 * request whose call to `translate` produced it. A kept translation of this very
 * story is returned at once, and a request that finds the same translation under
 * way waits for it. Otherwise this request makes it: `admit()` runs first (it
 * throws a TranslationRefused for a limit or the budget), only once this process
 * holds the claim and no other has stored it meanwhile, so a request that only
 * waits is never counted.
 *
 * `translate(source)` must throw for a failed or partial answer; nothing it throws
 * is stored, and every request waiting on that attempt gets the error, except a
 * refusal of the request that made it, after which each waiting request tries
 * once more on its own account. `sourceAt` is when `source` was read from Kiva:
 * a translation of an older reading never replaces one of a newer.
 */
export async function sharedTranslation(options, retried = false) {
  const { loanId, lang, source } = options
  const hash = sourceHash(source)
  const hit = await stored(loanId, lang, hash)
  if (hit != null) return { text: hit, made: false }
  const slot = `${loanId}:${lang}:${hash}`
  // Once more on this request's own account, when what it waited on ended in no
  // translation without failing: the maker was refused, or could not store it.
  const again = () => {
    if (retried) throw new TranslationFailed('translate_failed', 'the translation it waited for was not made')
    return sharedTranslation(options, true)
  }
  const under = making.get(slot)
  if (under) {
    let result
    try {
      result = await under
    } catch (e) {
      if (e instanceof TranslationRefused) return again()
      throw e
    }
    return result ? { ...result, made: false } : again()
  }
  const job = make({ ...options, hash, slot })
  making.set(slot, job)
  let result
  try {
    result = await job
  } finally {
    if (making.get(slot) === job) making.delete(slot)
  }
  return result ?? again()
}

async function make({ loanId, lang, hash, slot, source, sourceAt = Date.now(), loan, translate, admit = async () => {}, log = console.log }) {
  let token = null
  try {
    token = await store.claim(slot, CLAIM_MS)
  } catch {
    // No claim to be had: translate unshared rather than not at all.
    token = 'unclaimed'
  }
  if (!token) return follow({ loanId, lang, hash, slot })
  try {
    // Another process may have stored it between this request's read and its claim.
    const meanwhile = await stored(loanId, lang, hash)
    if (meanwhile != null) return { text: meanwhile, made: false }
    await admit()
    let text
    try {
      text = await translate(source)
    } catch (e) {
      // Marked before the claim is released, so the processes waiting on it report
      // this failure instead of each making an attempt.
      await store.claim(`failed:${slot}`, FAILED_MARK_MS).catch(() => {})
      throw e
    }
    // Stored before the claim is released, so a process waiting on the claim finds it.
    try {
      await store.put(loanId, lang, { hash, text, sourceAt }, keepUntil(loan), MAX_ENTRIES)
    } catch (e) {
      log(`[translate] could not store a translation: ${reasonOf(e)}`)
    }
    return { text, made: true }
  } finally {
    if (token !== 'unclaimed') await store.release(slot, token).catch(() => {})
  }
}

/**
 * Waits for the process that holds the claim to store its translation. Null when
 * it let go without storing one and without failing (it was refused): the caller
 * may then make it itself.
 */
async function follow({ loanId, lang, hash, slot }) {
  const deadline = Date.now() + FOLLOW_MS
  while (Date.now() < deadline) {
    await sleep(FOLLOW_POLL_MS)
    const text = await stored(loanId, lang, hash)
    if (text != null) return { text, made: false }
    let held = true
    try {
      held = await store.claimed(slot)
    } catch {
      /* unknown: keep waiting until the deadline */
    }
    if (!held) {
      const late = await stored(loanId, lang, hash)
      if (late != null) return { text: late, made: false }
      let failed = false
      try {
        failed = await store.claimed(`failed:${slot}`)
      } catch {
        /* unknown: treated as not failed */
      }
      // Its translation failed: this request fails too, and the next one tries again.
      if (failed) throw new TranslationFailed('translate_failed', 'the translation another server was making failed')
      return null
    }
  }
  throw new TranslationFailed('translate_failed', 'timed out waiting for another server to translate it')
}

/**
 * Deletes every translation of these loans. `closed`: Kiva itself reported them
 * closed, so for CLOSED_HOLD_MS nothing new is stored for them (a translation
 * finishing after this is not kept). A batch that merely does not list a loan
 * says less, so its sweep does not hold it. Never throws: a failure is logged and
 * left to the next sweep and the entries' own expiry.
 */
export async function forgetLoans(ids, { closed = false, log = console.log } = {}) {
  const loanIds = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0)
  if (!loanIds.length) return 0
  try {
    return await store.forget(loanIds, closed ? CLOSED_HOLD_MS : 0)
  } catch (e) {
    log(`[translate] could not delete translations of closed loans: ${reasonOf(e)}`)
    return 0
  }
}

/**
 * Deletes the translations of every cached loan that `fundraising` (a Set of the
 * loan ids a freshly published batch holds) does not. Run with each publish.
 *
 * `listedAt` is when that batch began reading Kiva's listing. A translation
 * written since is not judged by it: a loan posted after the listing passed it
 * is raising money though the batch does not hold it, and the next batch judges it.
 */
export async function sweepTranslations(fundraising, log = console.log, listedAt = Infinity) {
  let cached
  try {
    cached = await store.loanIds(listedAt)
  } catch (e) {
    log(`[translate] sweep could not list cached translations: ${reasonOf(e)}`)
    return 0
  }
  const closed = cached.filter((id) => !fundraising.has(id))
  const n = await forgetLoans(closed, { log })
  if (closed.length) log(`[translate] sweep: deleted the translations of ${closed.length} loans no longer raising money`)
  return n
}

/**
 * The timer's sweep. With a batch published in the last `freshMs`, the batch
 * decides, as on publish. Without one (refreshes failing), Kiva is asked about
 * the cached loans themselves through `lookup(ids)` (loanLifecycle's
 * resolveLoanDetails, which deletes those Kiva reports closed as it reads them);
 * a loan Kiva did not answer for is kept until its own expiry.
 */
export async function sweepOnTimer(state, lookup, { freshMs, log = console.log, now = Date.now() } = {}) {
  if (state.fundraisingIds && now - (state.fundraisingAt ?? 0) <= freshMs)
    return sweepTranslations(state.fundraisingIds, log, state.fundraisingListedAt)
  let cached
  try {
    cached = await store.loanIds()
  } catch (e) {
    log(`[translate] sweep could not list cached translations: ${reasonOf(e)}`)
    return 0
  }
  const closed = []
  // A few hundred at a time, as the detail lookups are paced (loanLifecycle).
  for (let i = 0; i < cached.length; i += 500) {
    try {
      for (const loan of await lookup(cached.slice(i, i + 500))) if (closedAtKiva(loan)) closed.push(loan.id)
    } catch (e) {
      log(`[translate] sweep could not ask Kiva about cached loans: ${reasonOf(e)}`)
    }
  }
  const n = await forgetLoans(closed, { closed: true, log })
  if (closed.length) log(`[translate] sweep: Kiva reports ${closed.length} cached loans closed; their translations are deleted`)
  return n
}

/**
 * Whether Kiva itself answered for this loan with anything but fundraising (a
 * lookup's shape, loanLifecycle): funded, expired, gone, or a status this server
 * does not name, such as refunded or in repayment. A check that got no answer
 * (kl_status_source 'unverified') says nothing either way.
 */
export function closedAtKiva(loan) {
  return loan?.kl_status_source === 'kiva' && loan.status !== 'fundraising'
}

function reasonOf(e) {
  return String(e?.message || e || 'unknown reason').split('\n', 1)[0].slice(0, 120)
}
