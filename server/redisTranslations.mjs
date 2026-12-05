/**
 * redisTranslations.mjs — translated loan stories in Redis, for the Node server
 * (runtime.mjs `translations`), so every dyno reads what any dyno made and a
 * restart keeps it. It shares klCache's connection and its RESP2/password-only
 * handshake. translations.mjs decides what is kept and for how long; this file
 * stores it under the rules memoryTranslations (runtime.mjs) states.
 *
 *   kl:xlate:v1:loan:<id>      hash: per language, the translation, the hash of the
 *                              English it was made from and its own expiry
 *                              (deflated, base64'd), and "<lang>@", when that
 *                              English was read. The hash expires with the last of
 *                              the languages it holds, so it goes by itself.
 *   kl:xlate:v1:written        sorted set of "<id>:<lang>" by when each was written:
 *                              what a sweep reads, and the oldest out when full.
 *   kl:xlate:v1:expires        the same members by expiry, so an entry that has
 *                              expired leaves the index too, and is never counted.
 *   kl:xlate:v1:closed:<id>    a loan Kiva reported closed: no entry is stored for it.
 *   kl:xlate:v1:claim:<slot>   the process making that translation; the others wait.
 *   kl:xlate:v1:rate:<bucket>  a client's requests in the current window.
 *
 * Writes, deletions and evictions are Lua scripts, so no other dyno's write can
 * land between a check and its change. The scripts touch loan hashes named by the
 * index rather than passed as keys, which one Redis (the addon) runs and a Redis
 * Cluster would refuse. Only commands an older Redis has (the addon predates 6.0):
 * no ZPOPMIN, no ZRANGE BYSCORE, no PEXPIRETIME, no multi-field HSET.
 *
 * Without REDISCLOUD_URL (a local run) everything is kept in memory. With it, the
 * store is Redis only, even when the connection never comes up: a call Redis fails or does not answer within REDIS_WAIT_MS
 * throws StoreUnavailable, and for REDIS_REST_MS after that calls throw at once,
 * so the route answers "try again" (503) and nothing is translated or charged
 * that other dynos could not see. A process-local copy would let two dynos each
 * make the same translation, and hold text Redis no longer has.
 *
 * Deletions and claim releases are sent even while resting. node-redis keeps one
 * connection per process and sends commands in order, queuing them while it
 * reconnects, so a deletion sent after a write that has not yet landed lands after
 * it. A claim that lands after its caller gave up waiting is released when it does.
 */
import zlib from 'node:zlib'
import { getRedisClient, redisConfigured } from './klCache.mjs'
import { memoryTranslations, StoreUnavailable, storeUnavailable } from './runtime.mjs'

/**
 * How long one call waits for Redis. The addon answers from Heroku in a few
 * milliseconds; a translate request has 28 s in all (aiChat) and node-redis queues
 * commands while it reconnects, so a stalled Redis must not hold the request.
 */
export const REDIS_WAIT_MS = 1500
/** After a call Redis failed or did not answer, how long the next calls are refused at once. */
const REDIS_REST_MS = 10_000


const PREFIX = 'kl:xlate:v1'
const loanKey = (loanId) => `${PREFIX}:loan:${loanId}`
const WRITTEN = `${PREFIX}:written`
const EXPIRES = `${PREFIX}:expires`
const closedKey = (loanId) => `${PREFIX}:closed:${loanId}`
const claimKey = (slot) => `${PREFIX}:claim:${slot}`
const rateKey = (bucket) => `${PREFIX}:rate:${bucket}`

// Shared by the scripts. KEYS[1] is the written index, KEYS[2] the expiry index,
// ARGV[1] the key prefix.
//   refresh(id): the loan's hash expires with the latest expiry among the languages
//     it still holds (each caller-clock keepUntil, as the indexes hold them).
//   drop(member): removes one "<id>:<lang>" entry everywhere.
//   prune(now): drops every entry whose expiry has passed.
const COMMON = `
local function refresh(id)
  local key = ARGV[1] .. ':loan:' .. id
  local latest = nil
  for _, f in ipairs(redis.call('HKEYS', key)) do
    if string.sub(f, -1) ~= '@' then
      local s = redis.call('ZSCORE', KEYS[2], id .. ':' .. f)
      if s and (not latest or tonumber(s) > latest) then latest = tonumber(s) end
    end
  end
  if latest then redis.call('PEXPIREAT', key, latest) end
end
local function drop(member)
  local at = string.find(member, ':', 1, true)
  redis.call('ZREM', KEYS[1], member)
  redis.call('ZREM', KEYS[2], member)
  if at then
    local id = string.sub(member, 1, at - 1)
    local lang = string.sub(member, at + 1)
    redis.call('HDEL', ARGV[1] .. ':loan:' .. id, lang, lang .. '@')
    refresh(id)
  end
end
local function prune(now)
  for _, m in ipairs(redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now)) do drop(m) end
end
`

// KEYS: written, expires, loan hash, closed marker, the writer's claim.
// ARGV: prefix, lang, packed, sourceAt, keepUntil, member, maxEntries, now, loanId, claim token.
// 0 when refused: the writer no longer holds its claim (a write that landed late,
// after the claim ran out and a closure's hold may have too), the loan is closed,
// or a newer reading's translation is kept.
const PUT = `${COMMON}
prune(ARGV[8])
if ARGV[10] ~= '' and redis.call('GET', KEYS[5]) ~= ARGV[10] then return 0 end
if redis.call('EXISTS', KEYS[4]) == 1 then return 0 end
local held = redis.call('HGET', KEYS[3], ARGV[2] .. '@')
if held and redis.call('HEXISTS', KEYS[3], ARGV[2]) == 1 and tonumber(held) > tonumber(ARGV[4]) then return 0 end
redis.call('HSET', KEYS[3], ARGV[2], ARGV[3])
redis.call('HSET', KEYS[3], ARGV[2] .. '@', ARGV[4])
redis.call('ZADD', KEYS[1], ARGV[8], ARGV[6])
redis.call('ZADD', KEYS[2], ARGV[5], ARGV[6])
refresh(ARGV[9])
local over = redis.call('ZCARD', KEYS[1]) - tonumber(ARGV[7])
if over > 0 then
  for _, m in ipairs(redis.call('ZRANGE', KEYS[1], 0, over - 1)) do drop(m) end
end
return 1
`

// KEYS: written, expires, loan hash, closed marker.
// ARGV: prefix, loanId, closedForMs, writtenBefore (or 'inf').
// 1 when any entry of the loan went.
const FORGET = `${COMMON}
local gone = 0
for _, f in ipairs(redis.call('HKEYS', KEYS[3])) do
  if string.sub(f, -1) ~= '@' then
    local member = ARGV[2] .. ':' .. f
    local at = redis.call('ZSCORE', KEYS[1], member)
    if ARGV[4] == 'inf' or not at or tonumber(at) < tonumber(ARGV[4]) then
      drop(member)
      gone = 1
    end
  end
end
if tonumber(ARGV[3]) > 0 then redis.call('SET', KEYS[4], '1', 'PX', ARGV[3]) end
return gone
`

// KEYS: written, expires. ARGV: prefix, now, writtenBefore (exclusive, or +inf).
const LOAN_IDS = `${COMMON}
prune(ARGV[2])
return redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[3])
`

// Deletes the claim only when it is still this process's: a claim that ran out
// and was taken by another process is that process's to release.
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"

const pack = (entry, keepUntil) =>
  zlib.deflateRawSync(Buffer.from(JSON.stringify({ h: entry.hash, t: entry.text, k: Math.round(keepUntil) }))).toString('base64')
function unpack(value, sourceAt) {
  if (!value) return null
  try {
    const { h, t, k } = JSON.parse(zlib.inflateRawSync(Buffer.from(value, 'base64')).toString('utf8'))
    // A language past its own expiry is not served, though its loan's hash lives on.
    if (typeof h !== 'string' || typeof t !== 'string' || !(k > Date.now())) return null
    return { hash: h, text: t, sourceAt: Number(sourceAt) || 0 }
  } catch {
    return null
  }
}

function idOf(member) {
  const id = Number(String(member).split(':', 1)[0])
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

const NO_REDIS = Symbol('Redis is not configured')

/**
 * The Redis store; `getClient` is the shared connection, or a test's own, and
 * `waitMs` and `restMs` stand in for REDIS_WAIT_MS and REDIS_REST_MS, and
 * `configured` for whether REDISCLOUD_URL is set.
 */
export function redisTranslations(getClient = getRedisClient, { waitMs = REDIS_WAIT_MS, restMs = REDIS_REST_MS, configured = redisConfigured() } = {}) {
  const mem = memoryTranslations() // only while Redis is not configured
  let restUntil = 0
  /**
   * `work` against Redis, or `local()` without Redis configured. Throws
   * StoreUnavailable when Redis fails, does not answer in waitMs, or is resting.
   * `always`: sent even while resting. `late(result)`: run when a call that was
   * given up on answers after all.
   */
  const run = async (work, local, { always = false, late } = {}) => {
    if (!always && Date.now() < restUntil) throw new StoreUnavailable('Redis is resting after failing')
    const call = (async () => {
      const client = await getClient()
      if (client) return work(client)
      // Configured but no client (it failed to connect, or the URL is wrong) is Redis
      // failing: answering from memory would split what the dynos see.
      if (configured) throw new StoreUnavailable('Redis is configured but not connected')
      return NO_REDIS
    })()
    let timer
    try {
      const result = await Promise.race([
        call,
        new Promise((_, reject) => (timer = setTimeout(() => reject(new StoreUnavailable('Redis did not answer in time')), waitMs))),
      ])
      return result === NO_REDIS ? local() : result
    } catch (e) {
      restUntil = Date.now() + restMs
      call.then((result) => result !== NO_REDIS && late?.(result), () => {})
      throw storeUnavailable(e) ? e : new StoreUnavailable(`Redis failed: ${e?.message || e}`)
    } finally {
      clearTimeout(timer)
    }
  }
  const script = (r, source, keys, args) => r.eval(source, { keys, arguments: args.map(String) })
  const release = (slot, token) =>
    run(
      async (r) => {
        await r.eval(RELEASE, { keys: [claimKey(slot)], arguments: [token] })
      },
      () => mem.release(slot, token),
      { always: true },
    )
  return {
    get: (loanId, lang) =>
      run(async (r) => {
        const [value, sourceAt] = await r.hmGet(loanKey(loanId), [lang, `${lang}@`])
        return unpack(value, sourceAt)
      }, () => mem.get(loanId, lang)),

    slot: (loanId, lang, slot) =>
      run(
        async (r) => {
          const [[value, sourceAt], held] = await r.multi().hmGet(loanKey(loanId), [lang, `${lang}@`]).exists(claimKey(slot)).exec()
          return { entry: unpack(value, sourceAt), claimed: Number(held) > 0 }
        },
        () => mem.slot(loanId, lang, slot),
      ),

    put: (loanId, lang, entry, keepUntil, maxEntries, claim) =>
      run(
        async (r) =>
          Number(
            await script(r, PUT, [WRITTEN, EXPIRES, loanKey(loanId), closedKey(loanId), claimKey(claim?.slot ?? '-')], [
              PREFIX, lang, pack(entry, keepUntil), Math.round(entry.sourceAt ?? 0), Math.round(keepUntil), `${loanId}:${lang}`, maxEntries, Date.now(), loanId, claim?.token ?? '',
            ]),
          ) === 1,
        () => mem.put(loanId, lang, entry, keepUntil, maxEntries, claim),
      ),

    forget: (loanIds, { closedForMs = 0, writtenBefore = Infinity } = {}) => {
      const before = Number.isFinite(writtenBefore) ? Math.round(writtenBefore) : 'inf'
      return run(
        async (r) => {
          const gone = await Promise.all(
            loanIds.map((id) => script(r, FORGET, [WRITTEN, EXPIRES, loanKey(id), closedKey(id)], [PREFIX, id, Math.round(closedForMs), before])),
          )
          return gone.reduce((n, g) => n + Number(g), 0)
        },
        () => mem.forget(loanIds, { closedForMs, writtenBefore }),
        { always: true },
      )
    },

    isClosed: (loanId) => run(async (r) => Number(await r.exists(closedKey(loanId))) > 0, () => mem.isClosed(loanId)),

    loanIds: (writtenBefore = Infinity) =>
      run(
        async (r) => {
          const before = Number.isFinite(writtenBefore) ? `(${Math.round(writtenBefore)}` : '+inf'
          const ids = (await script(r, LOAN_IDS, [WRITTEN, EXPIRES], [PREFIX, Date.now(), before])).map(idOf)
          return [...new Set(ids)].filter((id) => id != null)
        },
        () => mem.loanIds(writtenBefore),
      ),

    claim: (slot, ms) => {
      const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
      return run(
        async (r) => ((await r.set(claimKey(slot), token, { condition: 'NX', expiration: { type: 'PX', value: ms } })) === 'OK' ? token : null),
        () => mem.claim(slot, ms),
        // Won after its caller gave up: no one will make the translation, so let go.
        { late: (won) => won && release(slot, won).catch(() => {}) },
      )
    },

    claimed: (slot) => run(async (r) => Number(await r.exists(claimKey(slot))) > 0, () => mem.claimed(slot)),

    release,

    // The window's expiry is set with its first count, in one transaction, so a
    // bucket (a hash of the client's address) never outlives its window.
    count: (bucket, windowMs) =>
      run(
        async (r) => {
          const [, n] = await r
            .multi()
            .set(rateKey(bucket), '0', { condition: 'NX', expiration: { type: 'PX', value: windowMs } })
            .incr(rateKey(bucket))
            .exec()
          return Number(n)
        },
        () => mem.count(bucket, windowMs),
      ),
  }
}
