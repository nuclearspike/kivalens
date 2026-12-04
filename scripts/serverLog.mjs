// Reads the server log that Heroku returns after a release: crashes, errors to read, RSS warm-up, and
// whether the log is complete enough to say "no errors".
//
// A new server process has no data for RSS until it has published its first own batch, a few minutes
// after it starts; an RSS request still waiting for it after 25 seconds is answered 503. For each such
// answer server/klCore.mjs (serveRssFeed) logs "[rss] warming up: answered 503 to request <id>", the id
// being the X-Request-ID that Heroku's router gave the request and logs as request_id. A router line is
// warm-up only when it is an RSS request answered 503 with the warm-up answer's own size (WARMUP_BYTES,
// or 0 for a HEAD request, whose body the router does not relay; logged at=info, or as an H27 hang-up that
// carries the 503), and a mark from the same dyno names its request_id within MARK_TO_ROUTER_US of it.
// Each mark excuses at most one router line: within one request id and dyno, as many answers are excused
// as there are marks for them, the closest pairs first. The size and the time bound are both needed
// because a client may send its own X-Request-ID, so one id can name several requests: the size tells the
// warm-up answer from the portfolio feed's 503 (55 bytes), the bound keeps a mark near its own answer.
// Marks are paired across every stamped line, so an answer from before the release time uses up its mark. Nothing is inferred from process starts or restarts. A router 503 the
// server did not mark, because its line was dropped or the server answered 503 for another reason, is an
// error.
//
// Errors to read: any 5xx or router error (at=error) other than warm-up, among them an H12 on RSS (RSS
// answers a waiting reader itself after 25 seconds, RSS_READY_TIMEOUT_MS, inside Heroku's 30), a proxy
// refusal, a thrown Error, and a Heroku runtime error (R10, R14, ...). Router lines are read field by field
// with quoted values whole: a request path can hold spaces and the text "status=503" (a feed named
// "4mo repayment" was recorded on 2026-10-27), and is never read as a field of the router's own.

const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d) /

/** A log line's timestamp in microseconds since the epoch (Heroku writes six decimals); NaN without one. */
export function stampOf(line) {
  const m = line.match(STAMP)
  if (!m) return NaN
  return Date.parse(m[1] + m[3]) * 1000 + Number((m[2] ?? '').padEnd(6, '0').slice(0, 6))
}

// The body of a log line, after its timestamp: "heroku[router]: at=info ...", "app[web.1]: [KL] ...".
const bodyOf = (line) => line.slice(line.indexOf(' ') + 1)
/** A timestamp in microseconds as UTC, to the second: 2026-11-11T23:23:24. */
const utc = (us) => new Date(Math.floor(us / 1000)).toISOString().slice(0, 19)

const FIELD = /(\w+)=("(?:[^"\\]|\\.)*"|\S*)/g

/** The fields of a Heroku router line, with quoted values unquoted; null for any other line. */
export function routerFields(line) {
  const body = bodyOf(line)
  if (!body.startsWith('heroku[router]: ')) return null
  const fields = {}
  for (const [, key, raw] of body.slice('heroku[router]: '.length).matchAll(FIELD)) {
    if (!(key in fields)) fields[key] = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw
  }
  return fields
}

// The routes server/klCore.mjs serves as feeds: /rss/<criteria>, /rss?<parameters> and /rss.
const RSS_ROUTE = /^\/rss(\/|\?|$)/
/** The server's line for an RSS request it answered 503 while warming up, after Heroku's timestamp. */
export const WARMUP_MARK = /^app\[(?<dyno>web\.\d+)\]: \[rss\] warming up: answered 503 to request (?<id>\S+)$/
/** The size of the warm-up answer's body, "RSS filter data is still loading; retry shortly" (src/lib/rss.test.ts holds the two together). */
export const WARMUP_BYTES = 47
// How far apart a mark and the router line of its answer may be stamped, either way: the server writes
// the mark as it returns the answer, but Heroku stamps an app line when its log shuttle reads it, so the
// mark can carry the later time. Provisional, not measured: a pair further apart counts as an error, the
// safe direction.
const MARK_TO_ROUTER_US = 5_000_000
const CRASHED = /^heroku\[[\w.]+\]: State changed from \w+ to crashed/
// Heroku's line as it starts a dyno's process. The released code runs on a dyno only from its first start after the
// release: between the release and that start, the process the release replaced is still stopping (recorded
// 2026-10-23, analysis/deploys/2026-10-23T17-03-57_9bfd1259: release, Restarting, Stopping, exited, Starting).
// Every crash after the release fails the deploy. One before that start, or on a dyno whose start the log does not
// show, is not excused as the replaced code's: a log cut off at Heroku's 1,500 lines can show a restart after the new
// code's own crash as the first start, so the failure says only that it may be of the code before.
const STARTED = /^heroku\[(?<dyno>[\w.]+)\]: Starting process with command /
const OTHER_ERROR = /status=5\d\d|at=error|\[proxy\] (refused|error)|Error:|Error R\d\d/
// Heroku's notices that it dropped log lines, from Logplex or the dyno's log shuttle, in the shapes its
// error-codes page gives: "Error L10 (output buffer overflow)", "L11 (Tail buffer overflow)", "Error L12:",
// "Error L13:". The same words in the app's own lines are not a notice.
const LOST = /^(?:(?:heroku\[logplex\]|app\[log-shuttle\]):|\S+ heroku logplex - -) (?:Error )?L1[0-3]\b/

/** Sorts the stamped lines from `since` (epoch milliseconds) on. Lines come back in timestamp order. */
export function readServerLog(text, { since }) {
  const stamped = text.split('\n').filter((l) => Number.isFinite(stampOf(l)))
  const sinceUs = since * 1000
  const all = [...stamped].sort((a, b) => stampOf(a) - stampOf(b))

  const marks = all
    .map((l) => ({ m: bodyOf(l).match(WARMUP_MARK), us: stampOf(l) }))
    .filter(({ m }) => m)
    .map(({ m, us }) => ({ dyno: m.groups.dyno, id: m.groups.id, us }))
  const answers = []
  all.forEach((l, i) => {
    const f = routerFields(l)
    const size = f?.method === 'HEAD' ? '0' : String(WARMUP_BYTES)
    if (!f || f.status !== '503' || f.bytes !== size || !RSS_ROUTE.test(f.path ?? '')) return
    if (!(f.at === 'info' || (f.at === 'warning' && f.code === 'H27'))) return
    answers.push({ i, us: stampOf(l), id: f.request_id, dyno: f.dyno })
  })
  // A maximum matching of answers to marks within reach, each answer trying its closest mark first
  // (Kuhn's augmenting paths; a request id rarely has more than one answer and one mark).
  const reach = answers.map((a) => marks
    .map((k, m) => ({ m, d: Math.abs(a.us - k.us) }))
    .filter(({ m, d }) => marks[m].id === a.id && marks[m].dyno === a.dyno && d <= MARK_TO_ROUTER_US)
    .sort((x, y) => x.d - y.d)
    .map(({ m }) => m))
  const owner = new Map()
  const claim = (a, seen) => reach[a].some((m) => {
    if (seen.has(m)) return false
    seen.add(m)
    if (!owner.has(m) || claim(owner.get(m), seen)) {
      owner.set(m, a)
      return true
    }
    return false
  })
  const order = answers.map((_, a) => a).sort((x, y) => (Math.abs(answers[x].us - (marks[reach[x][0]]?.us ?? Infinity)) - Math.abs(answers[y].us - (marks[reach[y][0]]?.us ?? Infinity))))
  for (const a of order) claim(a, new Set())
  const warmAt = new Set([...owner.values()].map((a) => answers[a].i))
  const after = all.map((l, i) => ({ l, i })).filter(({ l }) => stampOf(l) >= sinceUs)
  const lines = after.map(({ l }) => l)
  const rssWarmup = after.filter(({ i }) => warmAt.has(i)).map(({ l }) => l)
  const warm = new Set(after.map(({ i }, n) => (warmAt.has(i) ? n : -1)).filter((n) => n >= 0))
  const isError = (l) => {
    const f = routerFields(l)
    if (f) return Number(f.status) >= 500 || f.at === 'error'
    // A mark is never an error, whatever text its request id holds.
    const body = bodyOf(l)
    return !WARMUP_MARK.test(body) && OTHER_ERROR.test(body)
  }
  const isCrash = (l) => {
    const f = routerFields(l)
    return f ? f.code === 'H10' : CRASHED.test(bodyOf(l))
  }
  // Each dyno's first process start from `since` on.
  const started = new Map()
  for (const l of lines) {
    const dyno = bodyOf(l).match(STARTED)?.groups.dyno
    if (dyno && !started.has(dyno)) started.set(dyno, stampOf(l))
  }
  // For a router line that names no dyno: the first start of a web dyno, which serves requests (a one-off run.N does not).
  const webStarts = [...started].filter(([dyno]) => dyno.startsWith('web.')).map(([, us]) => us)
  const firstStart = webStarts.length ? Math.min(...webStarts) : null
  // Whether the log shows the released code running on a crash's dyno before it (any dyno, for a router line that
  // names none). When it does not, the crash may be of the code the release replaced.
  const unattributed = (l) => {
    const f = routerFields(l)
    const dyno = f ? f.dyno || null : bodyOf(l).match(/^heroku\[([\w.]+)\]/)?.[1] ?? null
    const start = dyno ? started.get(dyno) : firstStart
    return start === undefined || start === null || stampOf(l) < start
  }

  return {
    stamped,
    lines,
    crashed: lines.filter(isCrash),
    unattributed,
    lost: lines.filter((l) => LOST.test(bodyOf(l))),
    rssWarmup,
    errors: lines.filter((l, i) => !warm.has(i) && isError(l)),
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * What the deploy reports about the log: `heroku logs`' exit status and output, and the release time in
 * epoch milliseconds. Whatever was read is judged even when the read failed, so a crash in a partial log
 * still fails the deploy; a log that is incomplete is never reported as "no errors".
 */
// Heroku's own line for a release ("app[api]: Release v717 created by user …"), seen in every deploy's log since v704.
const RELEASED = /^app\[api\]: Release v(\d+) created\b/
// How many lines the window must hold ahead of that line, stamped at least a minute before the release, to show it
// starts before anything after the release was delivered: a crash of the released code cannot be delivered before
// the release, so lines delivered before it bound the window. More than one, so a few lines delivered late cannot
// stand in for them. Provisional: the deploy logs from v704 to v717 hold 1,208 to 1,320 such lines and none out of
// order (measured 2026-12-04, analysis/deploys); lower it only on a log that shows a real window with fewer.
const LEAD_LINES = 20
const LEAD_US = 60_000_000

// Heroku API lines that change nothing that runs: a build (its release has a line of its own) and a log session, which
// the deploy's own read opens. Every other one after the checked release is a change to production, a false failure
// at worst.
const API_LINE = /^app\[api\]: (.*?)(?: by user .*)?$/
const UNCHANGING = /^(Build (started|succeeded|failed)|Log session created)\b/

function laterApiChange(stamped, served, servedAt) {
  const own = stamped.findIndex((l) => Number(bodyOf(l).match(RELEASED)?.[1]) === served)
  // Heroku stamps a release's own lines ("Deploy <commit>" or "Set FOO config vars", and "Release vN created") at the
  // same microsecond and delivers them in either order (v717: Deploy first; v718: Release first), so a line at that
  // microsecond is the release's own, whatever its order.
  const after = own >= 0
    ? stamped.filter((l) => stampOf(l) > stampOf(stamped[own]))
    : servedAt === null ? [] : stamped.filter((l) => stampOf(l) >= (servedAt + 1000) * 1000)
  return after
    .map((l) => bodyOf(l).match(API_LINE)?.[1])
    .find((m) => m && !UNCHANGING.test(m) && !(/^Release v\d+ created\b/.test(m) && Number(m.match(/v(\d+)/)?.[1]) <= served)) ?? null
}

export function judgeServerLog({ status, text }, { since, release, served = release, servedAt = null }) {
  const log = readServerLog(text, { since })
  const notes = []
  const incomplete = []
  if (status !== 0) incomplete.push(`heroku logs ${status === null ? 'was stopped' : `exited ${status}`}: ${text.trim().split('\n').at(-1)?.slice(0, 160) ?? ''}`)
  if (!log.lines.length) {
    incomplete.push(log.stamped.length ? `none of the ${log.stamped.length} lines Heroku returned is from after the release` : 'Heroku returned no log lines')
  } else {
    const earliest = log.stamped.reduce((a, b) => (stampOf(b) < stampOf(a) ? b : a))
    // Heroku hands back at most 1,500 lines; on a busy server they may start after the release.
    if (stampOf(earliest) > since * 1000) incomplete.push(`the ${log.stamped.length} lines Heroku returned start at ${utc(stampOf(earliest))} UTC, after the release`)
    // Timestamps alone cannot show the window reaches back to the release: Heroku does not deliver lines in order, so
    // one late line from before it can sit at the top of a window that has lost the lines after it. Heroku's own line
    // for the release can: the window is the last lines delivered, so everything delivered after that line is in it.
    else {
      // In the order Heroku returned them, which is the order they were delivered.
      const at = log.stamped.findIndex((l) => Number(bodyOf(l).match(RELEASED)?.[1]) === release)
      const lead = at < 0 ? 0 : log.stamped.slice(0, at).filter((l) => stampOf(l) <= since * 1000 - LEAD_US).length
      if (at < 0) incomplete.push(`Heroku's line for the release, "Release v${release} created", is not among the ${log.stamped.length} lines it returned`)
      else if (lead < LEAD_LINES) incomplete.push(`only ${lead} of the lines before Heroku's line for the release are from a minute or more before it, so the log may not reach back to the release (${LEAD_LINES} needed)`)
      // The release served, when it is a later one (a config-only release on this code): a log that reaches back to the
      // code's release holds its line too, and changes after it are counted from it.
      else if (served !== release && !log.stamped.some((l) => Number(bodyOf(l).match(RELEASED)?.[1]) === served)) incomplete.push(`Heroku's line for the release served, "Release v${served} created", is not among the ${log.stamped.length} lines it returned`)
    }
  }
  if (log.lost.length) incomplete.push(`Heroku dropped log lines: ${bodyOf(log.lost[0]).slice(0, 160)}`)

  if (log.rssWarmup.length) {
    const from = utc(stampOf(log.rssWarmup[0])).slice(11)
    const to = utc(stampOf(log.rssWarmup.at(-1))).slice(11)
    notes.push(`${plural(log.rssWarmup.length, 'RSS request')} answered 503 while the server built its first batch (${from === to ? from : `${from}-${to}`} UTC), the warm-up after a restart`)
  }

  return {
    log,
    notes,
    incomplete,
    // A crash the log shows on a dyno already running this code is named first: it is certainly this code's.
    crashed: log.crashed.find((l) => !log.unattributed(l)) ?? log.crashed[0] ?? null,
    // Whether every crash may be of the code the release replaced: the log does not show this code running on its dyno
    // before any of them. It fails the deploy all the same; the reader decides with the log in front of them.
    crashUncertain: log.crashed.length > 0 && log.crashed.every(log.unattributed),
    // The first release Heroku made after `served`, the release that was checked, if the log shows one.
    newerRelease: log.stamped.map((l) => Number(bodyOf(l).match(RELEASED)?.[1])).filter((n) => n > served).sort((a, b) => a - b)[0] ?? null,
    // The first Heroku API line after the checked release that changes production: "Deploy <commit>" (the same commit
    // again included: a forced rebuild is a new release), "Set FOO config vars", "Rollback to vN", a newer release.
    // After it means stamped later than that release's own "Release vN created" line (its other lines carry the same
    // microsecond). Without that line in the log, a second or more after the release's time, which Heroku gives to the
    // second.
    laterChange: laterApiChange(log.stamped, served, servedAt),
    errors: log.errors,
    summary: {
      lines: log.lines.length, crashed: log.crashed.length, errors: log.errors.length, rssWarmup: log.rssWarmup.length,
      ...(incomplete.length ? { incomplete } : {}),
    },
    // Appended to the final DEPLOYED line.
    tail: [
      log.errors.length ? `with ${plural(log.errors.length, 'error line')} in the server log to read` : '',
      incomplete.length ? 'and the server log not read in full' : '',
    ].filter(Boolean).join(' ').replace(/^and /, 'with '),
  }
}
