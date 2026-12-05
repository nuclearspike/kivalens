/**
 * runtime.mjs — what the server needs from the machine it runs on, supplied by
 * the host at startup: the Node server (prod.mjs and the Vite dev plugin) or the
 * Cloudflare Worker (cloudflare/kivalens).
 *
 *   cache      small text entries with an age (the A+ spreadsheet, a lender's loans,
 *              translations, borrower ages). Node: files in the OS temp directory
 *              (diskCache.mjs). Cloudflare: a SQLite table in the Durable Object.
 *   snapshots  the last published batch, so a restart can serve before its first
 *              refresh finishes. Node: Redis (klCache.mjs). Cloudflare: R2.
 *   usage      the Ask KivaLens spend counter and conversation log. Node: Redis
 *              (redisUsage.mjs). Cloudflare: SQLite.
 *   translations  loan stories translated for readers, shared by every process
 *              that serves them (translations.mjs says how they are kept and
 *              when they go). Node: Redis (redisTranslations.mjs).
 *
 * Every part defaults to memory, so tests and a bare import work without setup,
 * and the server modules never import a host's storage themselves: the Worker
 * bundle then contains no Redis or file-system code.
 */

/** Entries kept in memory for the life of the process. */
export function memoryCache() {
  const entries = new Map()
  return {
    async get(key, maxAgeMs) {
      const e = entries.get(key)
      if (!e) return null
      if (maxAgeMs && Date.now() - e.at > maxAgeMs) return null
      return e.value
    },
    async set(key, value) {
      entries.set(key, { value: String(value), at: Date.now() })
      return true
    },
    async cleanup({ prefix = '', maxAgeMs, maxFiles, maxBytes } = {}) {
      const removed = []
      let kept = [...entries].filter(([k]) => k.startsWith(prefix))
      const now = Date.now()
      if (maxAgeMs) {
        for (const [k, e] of kept) if (now - e.at > maxAgeMs) removed.push(k)
        kept = kept.filter(([k]) => !removed.includes(k))
      }
      kept.sort((a, b) => b[1].at - a[1].at) // newest first
      if (maxFiles && kept.length > maxFiles) {
        for (const [k] of kept.slice(maxFiles)) removed.push(k)
        kept = kept.slice(0, maxFiles)
      }
      if (maxBytes) {
        let total = 0
        for (const [k, e] of kept) {
          total += e.value.length
          if (total > maxBytes) removed.push(k)
        }
      }
      for (const k of removed) entries.delete(k)
      return removed
    },
  }
}

/** No snapshot store: nothing is saved and every load is a miss. */
export const noSnapshots = {
  async save() {},
  async load() {
    return null
  },
}

/** The spend counter and conversation log, in memory for the life of the process. */
export function memoryUsage() {
  const cost = {}
  let log = []
  const claimed = new Set()
  const LOG_CAP = 500
  return {
    async getSpend(month) {
      return cost[month] || 0
    },
    async addSpend(month, usd) {
      cost[month] = (cost[month] || 0) + usd
    },
    async pushLog(entry) {
      log.unshift(entry)
      if (log.length > LOG_CAP) log.length = LOG_CAP
    },
    async dayLogs(day) {
      return log.filter((e) => (e.at || '').slice(0, 10) === day)
    },
    // Only a shared store can say which process won; in memory nobody claims.
    async claimDigest() {
      return false
    },
    async clearThrough(day) {
      log = log.filter((e) => (e.at || '').slice(0, 10) > day)
    },
    async recent(n) {
      return log.slice(0, n)
    },
    // Test support: what claimDigest would need to remember.
    claimed,
  }
}

/**
 * A shared store is configured but did not answer (redisTranslations.mjs): the
 * caller answers "try again" rather than work from what only it can see.
 */
export class StoreUnavailable extends Error {
  name = 'StoreUnavailable'
}
/** Whether a failure is the shared store's not answering (by name, so a copy of this module agrees). */
export const storeUnavailable = (e) => e?.name === 'StoreUnavailable'

/**
 * Translations in memory for the life of the process: one process's own store,
 * and what the Node server falls back to while Redis is unreachable. The rules
 * are the shared store's (redisTranslations.mjs), so either behaves the same:
 *   - an entry is { hash, text, sourceAt }: sourceAt is when the English it was
 *     made from was read, and an entry made from an older reading never replaces
 *     one made from a newer (put answers false);
 *   - put given the writer's claim ({ slot, token }) is refused unless that claim
 *     is still held, so a write that lands after its claim ran out is not kept;
 *   - forget(ids, { closedForMs, writtenBefore }) deletes those loans' entries
 *     written before `writtenBefore` (all, without it) and, given closedForMs,
 *     refuses new entries for them that long: a translation that was under way
 *     when Kiva reported the loan closed is not kept;
 *   - an entry goes at its own keepUntil; past maxEntries the oldest written go.
 * A claim is one process's right to make a translation that others wait for.
 */
export function memoryTranslations() {
  const loans = new Map() // loanId -> Map(lang -> { hash, text, sourceAt, keepUntil, at, seq })
  const closed = new Map() // loanId -> until
  const claims = new Map() // slot -> { token, until }
  const counts = new Map() // bucket -> { n, until }
  let seq = 0 // orders writes made in the same millisecond, oldest first
  const live = (until) => until > Date.now()
  const entries = () => [...loans].flatMap(([loanId, langs]) => [...langs].map(([lang, e]) => ({ loanId, lang, e })))
  const drop = (loanId, lang) => {
    loans.get(loanId)?.delete(lang)
    if (!loans.get(loanId)?.size) loans.delete(loanId)
  }
  const prune = () => {
    for (const { loanId, lang, e } of entries()) if (!live(e.keepUntil)) drop(loanId, lang)
  }
  // Markers that have run out are dropped, so the maps hold only live ones.
  const expire = (map, untilOf) => {
    for (const [key, value] of map) if (!live(untilOf(value))) map.delete(key)
  }
  return {
    async get(loanId, lang) {
      const e = loans.get(loanId)?.get(lang)
      if (!e || !live(e.keepUntil)) return null
      return { hash: e.hash, text: e.text, sourceAt: e.sourceAt }
    },
    // What a process waiting on a claim needs, in one read: the entry, and whether
    // the claim is still held.
    async slot(loanId, lang, slot) {
      const held = claims.get(slot)
      return { entry: await this.get(loanId, lang), claimed: !!held && live(held.until) }
    },
    async put(loanId, lang, { hash, text, sourceAt = 0 }, keepUntil, maxEntries, claim) {
      if (claim) {
        const held = claims.get(claim.slot)
        if (!held || !live(held.until) || held.token !== claim.token) return false
      }
      if (live(closed.get(loanId) ?? 0)) return false
      const held = loans.get(loanId)?.get(lang)
      if (held && live(held.keepUntil) && held.sourceAt > sourceAt) return false
      if (!loans.has(loanId)) loans.set(loanId, new Map())
      loans.get(loanId).set(lang, { hash, text, sourceAt, keepUntil, at: Date.now(), seq: ++seq })
      prune()
      const all = entries().sort((a, b) => a.e.seq - b.e.seq)
      for (const { loanId: id, lang: l } of all.slice(0, Math.max(0, all.length - maxEntries))) drop(id, l)
      return true
    },
    async forget(loanIds, { closedForMs = 0, writtenBefore = Infinity } = {}) {
      let n = 0
      expire(closed, (until) => until)
      for (const id of loanIds) {
        const langs = loans.get(id)
        if (langs) {
          const before = langs.size
          for (const [lang, e] of [...langs]) if (e.at < writtenBefore) drop(id, lang)
          if ((loans.get(id)?.size ?? 0) < before) n++
        }
        if (closedForMs > 0) closed.set(id, Date.now() + closedForMs)
      }
      return n
    },
    async isClosed(loanId) {
      return live(closed.get(loanId) ?? 0)
    },
    async loanIds(writtenBefore = Infinity) {
      prune()
      return [...loans].filter(([, langs]) => [...langs.values()].some((e) => e.at < writtenBefore)).map(([id]) => id)
    },
    async claim(slot, ms) {
      expire(claims, (c) => c.until)
      if (claims.has(slot)) return null
      const token = `${Date.now()}-${Math.random()}`
      claims.set(slot, { token, until: Date.now() + ms })
      return token
    },
    async claimed(slot) {
      const held = claims.get(slot)
      return !!held && live(held.until)
    },
    async release(slot, token) {
      if (claims.get(slot)?.token === token) claims.delete(slot)
    },
    async count(bucket, windowMs) {
      expire(counts, (c) => c.until)
      const c = counts.get(bucket)
      if (!c) {
        counts.set(bucket, { n: 1, until: Date.now() + windowMs })
        return 1
      }
      return ++c.n
    },
  }
}

let parts = { cache: memoryCache(), snapshots: noSnapshots, usage: memoryUsage(), translations: memoryTranslations() }

/** Set by the host once, at startup, before the server does any work. */
export function configureRuntime(overrides) {
  parts = { ...parts, ...overrides }
}

/** Test support: back to memory for everything. */
export function resetRuntime() {
  parts = { cache: memoryCache(), snapshots: noSnapshots, usage: memoryUsage(), translations: memoryTranslations() }
}

// Every call through a facade returns a promise, whatever the store does: one
// that throws, or returns a plain value, reaches the caller as a rejection or a
// resolved value that the caller's own await and catch already handle.
export const cache = {
  get: async (key, maxAgeMs) => parts.cache.get(key, maxAgeMs),
  set: async (key, value) => parts.cache.set(key, value),
  cleanup: async (options) => parts.cache.cleanup(options),
}

export const snapshots = {
  save: async (snapshot, log) => parts.snapshots.save(snapshot, log),
  load: async (log) => parts.snapshots.load(log),
}

export const usage = {
  getSpend: async (month, options) => parts.usage.getSpend(month, options),
  addSpend: async (month, usd) => parts.usage.addSpend(month, usd),
  pushLog: async (entry) => parts.usage.pushLog(entry),
  dayLogs: async (day) => parts.usage.dayLogs(day),
  claimDigest: async (day) => parts.usage.claimDigest(day),
  clearThrough: async (day) => parts.usage.clearThrough(day),
  recent: async (n) => parts.usage.recent(n),
}

export const translations = {
  get: async (loanId, lang) => parts.translations.get(loanId, lang),
  put: async (loanId, lang, entry, keepUntil, maxEntries, claim) => parts.translations.put(loanId, lang, entry, keepUntil, maxEntries, claim),
  forget: async (loanIds, options) => parts.translations.forget(loanIds, options),
  isClosed: async (loanId) => parts.translations.isClosed(loanId),
  loanIds: async (writtenBefore) => parts.translations.loanIds(writtenBefore),
  claim: async (slot, ms) => parts.translations.claim(slot, ms),
  claimed: async (slot) => parts.translations.claimed(slot),
  release: async (slot, token) => parts.translations.release(slot, token),
  count: async (bucket, windowMs) => parts.translations.count(bucket, windowMs),
  slot: async (loanId, lang, slot) => parts.translations.slot(loanId, lang, slot),
}
