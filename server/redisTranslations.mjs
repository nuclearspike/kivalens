/**
 * redisTranslations.mjs — translated loan stories in Redis, for the Node server
 * (runtime.mjs `translations`), so every dyno reads what any dyno made and a
 * restart keeps it. It shares klCache's connection and its RESP2/password-only
 * handshake. translations.mjs decides what is kept and for how long; this file
 * stores it under the rules memoryTranslations (runtime.mjs) states.
 *
 *   kl:{xlate}:v1:loan:<id>     hash: per language, the translation and the hash of
 *                               the English it was made from (deflated, base64'd),
 *                               and "<lang>@", when that English was read. Expires
 *                               at the loan's keepUntil, so it goes by itself.
 *   kl:{xlate}:v1:written       sorted set of "<id>:<lang>" by when each was written:
 *                               what a sweep reads, and the oldest out when full.
 *   kl:{xlate}:v1:expires       the same members by keepUntil, so an entry that has
 *                               expired leaves the index too, and is never counted.
 *   kl:{xlate}:v1:closed:<id>   a loan Kiva reported closed: no entry is stored for it.
 *   kl:{xlate}:v1:claim:<slot>  the process making that translation; the others wait.
 *   kl:{xlate}:v1:rate:<bucket> a client's requests in the current window.
 *
 * Writes, deletions and evictions are Lua scripts, so no other dyno's write can
 * land between a check and its change. Every key carries the {xlate} hash tag, so
 * a script's keys are in one slot should the store ever be a cluster. Only
 * commands an older Redis has (the Redis Cloud addon predates 6.0): no ZPOPMIN,
 * no ZRANGE BYSCORE, no multi-field HSET.
 *
 * With Redis unconfigured or a command failing, that operation uses memory for
 * the life of the process: translating keeps working, unshared, and a
 * translation made then is made once per process, not once for every dyno.
 * Deletions always clear that memory too, so nothing kept there outlives its loan.
 */
import zlib from 'node:zlib'
import { getRedisClient } from './klCache.mjs'
import { memoryTranslations } from './runtime.mjs'

const PREFIX = 'kl:{xlate}:v1'
const loanKey = (loanId) => `${PREFIX}:loan:${loanId}`
const WRITTEN = `${PREFIX}:written`
const EXPIRES = `${PREFIX}:expires`
const closedKey = (loanId) => `${PREFIX}:closed:${loanId}`
const claimKey = (slot) => `${PREFIX}:claim:${slot}`
const rateKey = (bucket) => `${PREFIX}:rate:${bucket}`

// Removes one "<id>:<lang>" entry everywhere. Shared by the scripts below.
const DROP = `
local function drop(member)
  local at = string.find(member, ':', 1, true)
  if at then
    local lang = string.sub(member, at + 1)
    redis.call('HDEL', ARGV[1] .. ':loan:' .. string.sub(member, 1, at - 1), lang, lang .. '@')
  end
  redis.call('ZREM', KEYS[1], member)
  redis.call('ZREM', KEYS[2], member)
end
local function prune(now)
  for _, m in ipairs(redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now)) do drop(m) end
end
`

// KEYS: written, expires, loan hash, closed marker.
// ARGV: prefix, lang, packed, sourceAt, keepUntil, member, maxEntries, now.
// 0 when refused (the loan is closed, or a newer reading's translation is kept).
const PUT = `${DROP}
if redis.call('EXISTS', KEYS[4]) == 1 then return 0 end
local held = redis.call('HGET', KEYS[3], ARGV[2] .. '@')
if held and redis.call('HEXISTS', KEYS[3], ARGV[2]) == 1 and tonumber(held) > tonumber(ARGV[4]) then return 0 end
redis.call('HSET', KEYS[3], ARGV[2], ARGV[3])
redis.call('HSET', KEYS[3], ARGV[2] .. '@', ARGV[4])
redis.call('PEXPIREAT', KEYS[3], ARGV[5])
redis.call('ZADD', KEYS[1], ARGV[8], ARGV[6])
redis.call('ZADD', KEYS[2], ARGV[5], ARGV[6])
prune(ARGV[8])
local over = redis.call('ZCARD', KEYS[1]) - tonumber(ARGV[7])
if over > 0 then
  for _, m in ipairs(redis.call('ZRANGE', KEYS[1], 0, over - 1)) do drop(m) end
end
return 1
`

// KEYS: written, expires, loan hash, closed marker. ARGV: prefix, loanId, closedForMs.
const FORGET = `${DROP}
local n = redis.call('EXISTS', KEYS[3])
for _, f in ipairs(redis.call('HKEYS', KEYS[3])) do
  if string.sub(f, -1) ~= '@' then drop(ARGV[2] .. ':' .. f) end
end
redis.call('DEL', KEYS[3])
if tonumber(ARGV[3]) > 0 then redis.call('SET', KEYS[4], '1', 'PX', ARGV[3]) end
return n
`

// KEYS: written, expires. ARGV: prefix, now, writtenBefore (exclusive, or +inf).
const LOAN_IDS = `${DROP}
prune(ARGV[2])
return redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[3])
`

// Deletes the claim only when it is still this process's: a claim that ran out
// and was taken by another process is that process's to release.
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"

const pack = (entry) => zlib.deflateRawSync(Buffer.from(JSON.stringify({ h: entry.hash, t: entry.text }))).toString('base64')
function unpack(value, sourceAt) {
  if (!value) return null
  try {
    const { h, t } = JSON.parse(zlib.inflateRawSync(Buffer.from(value, 'base64')).toString('utf8'))
    return typeof h === 'string' && typeof t === 'string' ? { hash: h, text: t, sourceAt: Number(sourceAt) || 0 } : null
  } catch {
    return null
  }
}

function idOf(member) {
  const id = Number(String(member).split(':', 1)[0])
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The Redis store; `getClient` is the shared connection, or a test's own. */
export function redisTranslations(getClient = getRedisClient) {
  const mem = memoryTranslations()
  // Runs `work` against Redis, or `fallback` (the memory store) when there is no
  // Redis or the command fails.
  const withRedis = async (work, fallback) => {
    const client = await getClient()
    if (!client) return fallback()
    try {
      return await work(client)
    } catch {
      return fallback()
    }
  }
  const script = (r, source, keys, args) => r.eval(source, { keys, arguments: args.map(String) })
  return {
    get: (loanId, lang) =>
      withRedis(async (r) => {
        const [value, sourceAt] = await r.hmGet(loanKey(loanId), [lang, `${lang}@`])
        return unpack(value, sourceAt)
      }, () => mem.get(loanId, lang)),

    put: (loanId, lang, entry, keepUntil, maxEntries) =>
      withRedis(
        async (r) =>
          Number(
            await script(r, PUT, [WRITTEN, EXPIRES, loanKey(loanId), closedKey(loanId)], [
              PREFIX, lang, pack(entry), Math.round(entry.sourceAt ?? 0), Math.round(keepUntil), `${loanId}:${lang}`, maxEntries, Date.now(),
            ]),
          ) === 1,
        () => mem.put(loanId, lang, entry, keepUntil, maxEntries),
      ),

    async forget(loanIds, closedForMs = 0) {
      const local = await mem.forget(loanIds, closedForMs)
      const client = await getClient()
      if (!client) return local
      // A failure here is the caller's to log (translations.mjs forgetLoans): the
      // shared copy is still there, to go by the next sweep or its own expiry.
      const deleted = await Promise.all(
        loanIds.map((id) => script(client, FORGET, [WRITTEN, EXPIRES, loanKey(id), closedKey(id)], [PREFIX, id, Math.round(closedForMs)])),
      )
      return deleted.reduce((n, d) => n + Number(d), 0)
    },

    async loanIds(writtenBefore = Infinity) {
      const local = await mem.loanIds(writtenBefore)
      const shared = await withRedis(
        async (r) => {
          const before = Number.isFinite(writtenBefore) ? `(${Math.round(writtenBefore)}` : '+inf'
          return (await script(r, LOAN_IDS, [WRITTEN, EXPIRES], [PREFIX, Date.now(), before])).map(idOf)
        },
        () => [],
      )
      return [...new Set([...shared, ...local])].filter((id) => id != null)
    },

    claim: (slot, ms) =>
      withRedis(
        async (r) => {
          const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
          const ok = await r.set(claimKey(slot), token, { condition: 'NX', expiration: { type: 'PX', value: ms } })
          return ok === 'OK' ? token : null
        },
        () => mem.claim(slot, ms),
      ),

    claimed: (slot) => withRedis(async (r) => Number(await r.exists(claimKey(slot))) > 0, () => mem.claimed(slot)),

    release: (slot, token) =>
      withRedis(
        async (r) => {
          await r.eval(RELEASE, { keys: [claimKey(slot)], arguments: [token] })
        },
        () => mem.release(slot, token),
      ),

    // The window's expiry is set with its first count, in one transaction, so a
    // bucket (a hash of the client's address) never outlives its window.
    count: (bucket, windowMs) =>
      withRedis(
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
