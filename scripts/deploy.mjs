#!/usr/bin/env node
// Deploys one commit to www.kivalens.org, and is the only way a commit should get there.
//
//   node scripts/deploy.mjs <commit> --dry-run    every step but the two pushes, and the live checks on
//                                                  production as it is
//   node scripts/deploy.mjs <commit> --yes        the deploy
//   [--gate <summary.json>]                        reuse a passed gate run of the same commit
//   [--site <url>] [--app <name>]                  another site and Heroku app, to test this script
//
// In order: local master must be the commit (a deploy pushes local master, scripts/deployPush.mjs, and holds
// it still while it pushes), and
// GitHub's and Heroku's master must both fast-forward to it; the release gate
// (scripts/gate.mjs) passes; the live checks (scripts/smoke-live.mjs) run on production as it is, so a
// failure afterwards can be told apart from one that was already there; push to GitHub, then to Heroku;
// wait until the live page serves the gated build's entry script byte for byte (or, when Heroku built on
// another UTC day than the gate, the commit built again for that day: the build stamps its day into the
// app, scripts/buildDay.mjs); run the live checks
// again; read the server log since the release. A failure at any step ends in a banner that says what
// failed, what production is running, and the rollback command. The script does not roll back by itself:
// a person decides that, with the failure in front of them. Records go to analysis/deploys/ in the main
// checkout.
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { judgeServerLog } from './serverLog.mjs'
import { buildsToCompare, gateBuildDays, herokuBuildDays } from './buildDay.mjs'
import { stepProblems } from './gateSteps.mjs'
import { checkReleaseUpdate } from './releaseNotes.mjs'
import { holdBranch, localBranchProblem, pushArgs, releaseOnSignals, stopGroup } from './deployPush.mjs'
import { commitRelease, mergeReleases, rollbackTarget, servedRelease, slugOf, slugsOfCommit } from './herokuReleases.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null }
const TAKES_VALUE = ['--gate', '--site', '--app']
const APP = opt('--app') ?? 'kivalens'
const SITE = (opt('--site') ?? 'https://www.kivalens.org').replace(/\/$/, '')
const BRANCH = 'master'
const LIVE_WAIT_MS = 6 * 60_000
// A push that has run this long has stalled, and it holds local master (holdBranch) while it runs. The Heroku push
// includes Heroku's build, about a minute and a half for v717 (analysis/deploys/2026-11-23T23-51-07_3f4f3445).
// Provisional: no push has been measured near it.
const PUSH_TIMEOUT_MS = 20 * 60_000
const dryRun = args.includes('--dry-run')
const yes = args.includes('--yes')
const commitArg = args.find((a, i) => !a.startsWith('--') && !TAKES_VALUE.includes(args[i - 1]))
if (!commitArg || dryRun === yes) {
  console.error('usage: node scripts/deploy.mjs <commit> --dry-run | --yes  [--gate <summary.json>] [--site <url>] [--app <name>]')
  process.exit(2)
}

const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const sha = git('rev-parse', '--verify', `${commitArg}^{commit}`)
const short = sha.slice(0, 8)
const MAIN = path.dirname(path.resolve(REPO, git('rev-parse', '--git-common-dir')))
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const rec = path.join(MAIN, 'analysis', 'deploys', `${stamp}_${short}${dryRun ? '_dry-run' : ''}`)
fs.mkdirSync(rec, { recursive: true })

const summary = { commit: sha, dryRun, startedAt: new Date().toISOString(), steps: [] }
function say(line = '') {
  console.log(line)
  fs.appendFileSync(path.join(rec, 'deploy.log'), line + '\n')
}
function done(name, detail) {
  summary.steps.push({ name, ok: true, detail })
  say(`PASS  ${name} — ${detail}`)
}
function save() {
  summary.endedAt = new Date().toISOString()
  fs.writeFileSync(path.join(rec, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
}

// Runs a command, showing its output and keeping it in <name>.log. With group, the command leads its own process
// group, so it can be stopped with everything it started (stopGroup); only the pushes need that, and every other
// command stays in the deploy's group, so Ctrl-C stops it with the deploy. With timeoutMs (group only), a command
// still running then is stopped and reported as timedOut. It is done when it exits: a helper it started can keep its
// output open after that, so the output is read for 2 s more at most.
let activeChild = null
// Push groups that could not be stopped: while any may still run, master stays held (releaseUnlessSurvivor).
const survivors = new Set()
// Set by a stop signal while master is held (releaseOnSignals): from then on no push is started.
let stopRequested = false
function run(name, cmd, cmdArgs, { quiet = false, env = {}, group = false, timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    if (group && stopRequested) {
      resolve({ status: null, text: '', stdout: '', timedOut: false })
      return
    }
    const file = fs.createWriteStream(path.join(rec, `${name}.log`))
    const child = spawn(cmd, cmdArgs, { cwd: REPO, env: { ...process.env, ...env }, detached: group })
    activeChild = child
    let timedOut = false
    let settled = false
    // At the limit the group is stopped; one that will not stop is kept as a survivor (master stays held) and the run
    // ends there, without waiting for an exit that may never come.
    const timer = group && timeoutMs
      ? setTimeout(async () => {
          timedOut = true
          if (!(await stopGroup(child.pid))) {
            survivors.add(child.pid)
            void settle(null)
          }
        }, timeoutMs)
      : null
    let text = ''
    let stdout = ''
    const take = (chunk) => {
      text += chunk
      file.write(chunk)
      if (!quiet) process.stdout.write(chunk)
    }
    const settle = async (status) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // A command in its own group is finished only when nothing it started is left, so nothing that follows (a
      // failure's exit, the release of master) runs while one of its helpers still does.
      // A push is done only when nothing it started is left; one that outlives even SIGKILL keeps master held.
      if (group && !survivors.has(child.pid) && !(await stopGroup(child.pid))) survivors.add(child.pid)
      if (activeChild === child) activeChild = null
      child.stdout.destroy()
      child.stderr.destroy()
      file.end(() => resolve({ status, text, stdout, timedOut }))
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      take(chunk)
    })
    child.stderr.on('data', take)
    child.on('error', (e) => {
      take(`\n${e}\n`)
      void settle(null)
    })
    child.on('close', (status) => void settle(status))
    child.on('exit', (status) => setTimeout(() => void settle(status), 2_000).unref())
  })
}

// How many of Heroku's releases are read: all of them for this app (717 on 2026-12-04, when -n 1000 returned every
// one), so a run of failed or config-only releases never hides the way back or this commit's build.
const RELEASES_READ = 1000
// Heroku's releases, newest first, as last read; the newest release before the deploy, whatever its status;
// and the release production served then.
let history = []
let previous = null
let live = null
// The release Heroku marks current in the read after the push, once that read is made.
let servedAfter = null
// What became of production under the live checks (step 9), for the failure banner: it changed, or it could not be read.
let changedUnder = null
const releaseText = (r) => `v${r.version} (${r.description})`
let pushedOrigin = false
let herokuPushUnsettled = false
// After a Heroku push that ran to a clean exit, what is known of the release it made (set by the release step).
let herokuPushed = false
let herokuReleaseNote = 'its release could not be read'
let released = null
function fail(name, reason) {
  summary.steps.push({ name, ok: false, detail: reason })
  summary.outcome = 'failed'
  save()
  const was = live ? releaseText(live) : 'not known: Heroku marked no release current'
  // What Heroku marks current in the read after the push, when that read was made and differs.
  const now = servedAfter && servedAfter.version !== live?.version ? `; Heroku now marks ${releaseText(servedAfter)} current` : ''
  say('')
  say('!'.repeat(78))
  say(`DEPLOY FAILED at "${name}": ${reason}`)
  if (changedUnder) {
    say(`${changedUnder}. This deploy checked v${released.version}; what runs now was not checked by it.`)
    say(`Look before doing anything: heroku releases -a ${APP}`)
  } else if (released) {
    // Never back to another build of this same commit: its code is what failed.
    const good = rollbackTarget(history, released, slugsOfCommit(history, sha))
    summary.rollbackTo = good && { version: good.version, description: good.description }
    save()
    say(`Production is running v${released.version}, this commit's code, and it failed the step above.`)
    if (good) {
      say(`The newest release before it that succeeded with other code is ${releaseText(good)}. To go back to it:`)
      say(`    heroku rollback v${good.version} -a ${APP}`)
    } else {
      say(`None of the ${history.length} releases of ${APP} read before it succeeded with other code. Choose one in:`)
      say(`    heroku releases -a ${APP} -n ${RELEASES_READ}`)
    }
    say('Decide with the failure in front of you: if the step that failed was already failing before')
    say('the deploy (see smoke-before.json), rolling back does not fix it.')
  } else if (herokuPushUnsettled) {
    say(`The push to Heroku was stopped before it finished, so whether Heroku released it is not known.`)
    say(`Before deploying again, look: heroku releases -a ${APP} (production before this deploy: ${was}${now}).`)
  } else if (herokuPushed) {
    say(`The push to Heroku finished, but ${herokuReleaseNote}.`)
    say(`Before deploying again, look: heroku releases -a ${APP} (production before this deploy: ${was}${now}).`)
  } else {
    const runs = servedAfter ? releaseText(servedAfter) : was
    say(previous ? `Nothing was released. Production runs ${runs}.` : 'Nothing was released.')
    if (pushedOrigin) say(`GitHub's ${BRANCH} is at ${short}, ahead of production; the next deploy takes it from there.`)
  }
  say(`Record: ${rec}`)
  say('!'.repeat(78))
  process.exit(1)
}

// Heroku's releases, newest first, from the CLI's standard output alone: the CLI writes warnings to
// standard error (Node deprecation notices, "update available"), and those can hold a "[" of their own.
let releasesProblem = ''
async function releases(n) {
  const r = await run('heroku-releases', 'heroku', ['releases', '-a', APP, '-n', String(n), '--json'], { quiet: true })
  releasesProblem = r.text.trim().split('\n').filter((l) => !/DeprecationWarning|trace-deprecation|update available/.test(l)).at(-1) ?? ''
  if (r.status !== 0) return null
  try {
    const list = JSON.parse(r.stdout)
    return Array.isArray(list) ? list : null
  } catch {
    return null
  }
}

async function liveEntry() {
  const res = await fetch(`${SITE}/`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(20_000) })
  // A page Heroku or the server answers with an error is not the site serving this build, whatever script it names.
  if (!res.ok) throw new Error(`${SITE}/ answered ${res.status}`)
  const entry = /\/assets\/index-[\w-]+\.js/.exec(await res.text())?.[0] ?? null
  return entry
}
async function sha256Of(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  // A browser loads the entry as a module script only with a JavaScript type (production: text/javascript; charset=utf-8):
  // one header, whose type before any parameters is exactly a JavaScript one. Several headers come back joined by ", ".
  // Only HTTP whitespace (space, tab) may surround it, as a browser's MIME parser allows; a no-break space is not.
  const type = res.headers.get('content-type') ?? ''
  if (!/^[ \t]*(text|application)\/javascript[ \t]*(;[^,]*)?$/i.test(type)) throw new Error(`${url} answered with content-type "${type}", which a browser will not run as a module script`)
  return crypto.createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex')
}

say(`${dryRun ? 'DRY RUN: ' : ''}deploy ${sha} to ${SITE} (Heroku app ${APP})`)
say(`record: ${rec}`)

// 1. Local master must be the commit, and both remotes must fast-forward to it.
const localHead = () => {
  try {
    return git('rev-parse', '--verify', `refs/heads/${BRANCH}`)
  } catch {
    return null
  }
}
const localProblem = localBranchProblem(localHead(), sha, BRANCH)
if (localProblem) fail(`local ${BRANCH}`, localProblem)
done(`local ${BRANCH}`, `at ${short}`)
for (const remote of ['origin', 'heroku']) {
  const f = await run(`fetch-${remote}`, 'git', ['fetch', remote, BRANCH], { quiet: true })
  if (f.status !== 0) fail('remotes', `git fetch ${remote} failed: ${f.text.trim().split('\n').at(-1)}`)
  const head = git('rev-parse', `refs/remotes/${remote}/${BRANCH}`)
  summary[`${remote}Before`] = head
  if (head === sha) {
    done(`${remote} ${BRANCH}`, `already at ${short}`)
    continue
  }
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', head, sha], { cwd: REPO })
  } catch {
    fail('remotes', `${short} is not a fast-forward of ${remote}/${BRANCH} (${head.slice(0, 8)}). Rebase onto it first.`)
  }
  const n = git('rev-list', '--count', `${head}..${sha}`)
  done(`${remote} ${BRANCH}`, `${head.slice(0, 8)} → ${short}, ${n} commit${n === '1' ? '' : 's'}`)
}

// Require a fresh What’s New entry before either push, including with --gate.
try {
  done('What’s New', checkReleaseUpdate(git, summary.herokuBefore, sha))
} catch (error) {
  fail('What’s New', error.message)
}

// 2. What production runs now, for the rollback command.
const before = await releases(RELEASES_READ)
if (!before?.length) fail('heroku', `the Heroku CLI could not read ${APP}'s releases${releasesProblem ? `: ${releasesProblem.slice(0, 160)}` : ''} (see heroku-releases.log; "heroku login" if it is signed out)`)
history = before
previous = before[0]
// A failed release is never served: production runs the release Heroku marks current.
live = servedRelease(before)
summary.previousRelease = { version: previous.version, description: previous.description, status: previous.status }
summary.liveRelease = live && { version: live.version, description: live.description, slug: slugOf(live) }
done('production now', live
  ? `v${live.version}, ${live.description}${previous !== live ? ` (the newest release, v${previous.version}, is ${previous.status})` : ''}`
  : `Heroku marks none of the ${before.length} releases read current (the newest, v${previous.version}, is ${previous.status})`)

// 3. The gate.
let gate
const gateFile = opt('--gate')
if (gateFile) {
  gate = JSON.parse(fs.readFileSync(gateFile, 'utf8'))
  if (gate.commit !== sha) fail('gate', `${gateFile} is a gate run of ${gate.commit?.slice(0, 8)}, not ${short}`)
  if (!gate.passed || !gate.entry) fail('gate', `${gateFile} did not pass`)
  // A build-only run (gate.mjs --build-only, which this script uses to build for Heroku's day) passes
  // without tests, lint or audit; it is not a gate.
  const problems = gate.buildOnly ? ['it is a build-only run'] : stepProblems(gate.steps)
  if (problems.length) fail('gate', `${gateFile} is not a full gate run: ${problems.join('; ')}`)
  done('gate', `reused ${gateFile}`)
} else {
  say('\nrunning the gate (several minutes)…')
  const g = await run('gate', 'node', [path.join(REPO, 'scripts', 'gate.mjs'), sha, '--out', path.join(rec, 'gate')])
  gate = JSON.parse(fs.readFileSync(path.join(rec, 'gate', 'summary.json'), 'utf8'))
  if (g.status !== 0 || !gate.passed) {
    // Each failed step with its detail, then whatever else stepProblems found (a step missing, extra or out of order).
    const failedSteps = gate.steps.filter((s) => !s.ok)
    const why = [...failedSteps.map((s) => `${s.name} (${s.detail})`), ...(gate.problems ?? []).filter((p) => !failedSteps.some((s) => p === `${s.name} failed`))]
    fail('gate', `failed: ${why.join('; ') || 'see gate/'}`)
  }
  done('gate', gate.steps.map((s) => `${s.name} ${s.detail}`).join('; '))
}
summary.entry = gate.entry
// The day the gate built for, which the build stamps into the app as its version (scripts/buildDay.mjs).
const gateDays = gateBuildDays(gate)
summary.gateBuildDays = gateDays

// A KL_BUILD_DAY on the Heroku app would stamp every release with that day instead of its own, and a
// gate pinned to the same day would match it. Production builds for the day it builds on.
const pin = await run('heroku-config', 'heroku', ['config:get', 'KL_BUILD_DAY', '-a', APP], { quiet: true })
if (pin.status !== 0) fail('heroku config', `could not read ${APP}'s KL_BUILD_DAY setting; see heroku-config.log`)
if (pin.stdout?.trim()) fail('heroku config', `${APP} has KL_BUILD_DAY=${pin.stdout.trim()}; every release would carry that day as its version. Unset it first.`)

// 4. Production as it is, so a later failure can be compared with one that was already there.
say('\nlive checks on production before the deploy:')
const pre = await run('smoke-before', 'node', [path.join(REPO, 'scripts', 'smoke-live.mjs'), '--url', SITE, '--json', path.join(rec, 'smoke-before.json')])
summary.smokeBefore = pre.status === 0 ? 'passed' : 'failed'
if (pre.status === 0) done('production before', 'every live check passes')
else say(`NOTE  production before — some checks already fail; the deploy goes ahead, and they are compared afterwards`)

if (dryRun) {
  say('\nDRY RUN: would now run')
  say(`    git ${pushArgs('origin', BRANCH).join(' ')}`)
  say(`    git ${pushArgs('heroku', BRANCH).join(' ')}`)
  say(`then wait for ${gate.entry.path} (sha256 ${gate.entry.sha256.slice(0, 16)}…, built for ${gateDays.join(' or ')}) on ${SITE} and run the live checks;`)
  say(`if Heroku built on another UTC day and serves another script, the commit is built again for that day and compared.`)
  summary.outcome = 'dry run'
  save()
  process.exit(0)
}

// 5. Push: GitHub first, so the code on GitHub is never behind the code that is live.
let beforeEntry = null
try {
  beforeEntry = await liveEntry()
} catch {
  // compared with what the site serves after the push; an answer now is not required
}
let herokuPushStartedAt = null
// Local master can move while the gate runs, so it is checked again here; and it is held still from this check
// until both pushes are done, since each push sends whatever master is when it runs.
let releaseBranch = () => {}
try {
  releaseBranch = holdBranch(path.resolve(REPO, git('rev-parse', '--git-common-dir')), BRANCH, git('rev-parse', '--show-ref-format'))
} catch (e) {
  fail(`hold local ${BRANCH}`, e?.code === 'EEXIST' ? `another git command is changing local ${BRANCH} (refs/heads/${BRANCH}.lock exists); deploy again once it is done` : String(e?.message ?? e))
}
// A push may read master more than once (git's HTTPS helper hands the ref to a send-pack of its own), so master stays
// held until no process of any push is left. A push still running when the deploy ends (an error it did not catch) is
// killed with everything it started, and waited for, at most 2 s: left running, it could make a Heroku release that
// nothing then checks. Whatever cannot be stopped keeps master held, and the deploy says so.
const groupAlive = (pid) => {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}
const releaseUnlessSurvivor = () => {
  const alive = [...survivors].filter(groupAlive)
  if (alive.length) {
    console.error(`local ${BRANCH} stays held (refs/heads/${BRANCH}.lock): process group ${alive.join(', ')} of a push could not be stopped. Stop it, then delete the lock.`)
    return
  }
  releaseBranch()
}
process.on('exit', () => {
  if (activeChild?.pid && groupAlive(activeChild.pid)) {
    try {
      process.kill(-activeChild.pid, 'SIGKILL')
    } catch {
      // already gone
    }
    const nap = new Int32Array(new SharedArrayBuffer(4))
    for (let i = 0; i < 40 && groupAlive(activeChild.pid); i++) Atomics.wait(nap, 0, 0, 50)
    if (groupAlive(activeChild.pid)) survivors.add(activeChild.pid)
  }
  releaseUnlessSurvivor()
})
const stopReleasingOnSignals = releaseOnSignals({
  release: () => releaseUnlessSurvivor(),
  activeChild: () => activeChild,
  onSignal: () => {
    stopRequested = true
  },
  onStopped: (signal, gone) =>
    fail('stopped', `${signal} during the pushes; ${gone ? `local ${BRANCH} is released` : `a process of the push could not be stopped, so local ${BRANCH} stays held (refs/heads/${BRANCH}.lock): stop it, then delete the lock`}. Before deploying again, see where GitHub's and Heroku's ${BRANCH} are (git ls-remote origin ${BRANCH}; heroku releases -a ${APP})`),
})
const moved = localBranchProblem(localHead(), sha, BRANCH)
if (moved) fail(`local ${BRANCH}`, moved)
done(`hold local ${BRANCH}`, `at ${short} until both pushes are done`)
// The stop handler exits the deploy once the push under way is stopped; until then nothing more is done here.
const untilStopped = () => new Promise(() => {})
for (const remote of ['origin', 'heroku']) {
  if (summary[`${remote}Before`] === sha) continue
  if (stopRequested) await untilStopped()
  say(`\npushing to ${remote}…`)
  if (remote === 'heroku') {
    herokuPushStartedAt = Date.now()
    herokuPushUnsettled = true
  }
  const p = await run(`${remote}-push`, 'git', pushArgs(remote, BRANCH), { group: true, timeoutMs: PUSH_TIMEOUT_MS })
  if (stopRequested) await untilStopped()
  if (survivors.size) fail(`push to ${remote}`, `git push exited ${p.status}, and something it started could not be stopped; no further push is made`)
  // A push that ran to its own exit, success or refusal, settles what Heroku did; one stopped by the timeout does
  // not, and its failure below says so.
  if (remote === 'heroku' && !p.timedOut && p.status !== null) herokuPushUnsettled = false
  if (remote === 'heroku' && p.status === 0) herokuPushed = true
  if (remote === 'heroku' && p.status !== 0 && !p.timedOut) {
    // git can exit with an error after Heroku took the push (a connection lost at the end); Heroku's master says which.
    const seen = await run('heroku-ls-remote', 'git', ['ls-remote', 'heroku', `refs/heads/${BRANCH}`], { quiet: true })
    const head = seen.status === 0 ? seen.stdout.split(/\s/)[0] : null
    if (head === sha) {
      herokuPushed = true
      say(`NOTE  git push to heroku exited ${p.status}, but Heroku's ${BRANCH} is ${short}: it took the push`)
      done(`push to ${remote}`, 'taken')
      continue
    }
    // Heroku can go on building after git has gone (a lost connection), so anything but the commit is not known.
    herokuPushUnsettled = true
  }
  if (p.timedOut) {
    fail(`push to ${remote}`, `git push was still running after ${PUSH_TIMEOUT_MS / 60_000} minutes and was stopped. Before deploying again, see where ${remote}'s ${BRANCH} is${remote === 'heroku' ? ` and whether Heroku released it (heroku releases -a ${APP})` : ''}`)
  }
  if (p.status !== 0) {
    const last = p.text.trim().split('\n').slice(-3).join(' | ')
    fail(`push to ${remote}`, `git push exited ${p.status}: ${last}`)
  }
  if (remote === 'origin') pushedOrigin = true
  done(`push to ${remote}`, 'done')
}
releaseUnlessSurvivor()
stopReleasingOnSignals()

// 6. The release this push made.
const after = await releases(RELEASES_READ)
if (!after) fail('release', `could not read Heroku's releases after the push${releasesProblem ? `: ${releasesProblem.slice(0, 160)}` : ''}`)
// What the read after the push marks current, unless it is older than what the read before marked: then it is out of
// date, and the banner keeps to the earlier read.
servedAfter = after?.find((r) => r.current === true && (!live || r.version >= live.version)) ?? null
// Both reads as one: the push makes new releases, and a shorter read after it must not drop the way back.
history = mergeReleases(before, after)
// Heroku already had the commit, so nothing was pushed to it (as when Heroku finished a push an earlier deploy lost
// track of): its release was made before this deploy, and the checks go on from there.
const herokuPushedNothing = summary.herokuBefore === sha
// The release Heroku serves must run a build of this commit; a config-only release or a rollback after that build
// runs its code and is checked like it (scripts/herokuReleases.mjs).
const found = commitRelease(after, sha, { previousVersion: previous.version, pushedNothing: herokuPushedNothing, liveVersion: live?.version ?? null, history })
if (found.problem) {
  herokuReleaseNote = found.note
  fail('release', found.problem)
}
const { served, build, since } = found
summary.release = { version: served.version, description: served.description, status: served.status, build: build.version, since: since.version }
released = served
done('release', `v${served.version}${served !== build ? `, which runs v${build.version}'s build of ${short}` : ''}`)

// 7. The live site serves this build. The build stamps its UTC day into the app, so Heroku's build matches
// the gate's only when both were made for the same day. The gate's build counts when it was made for a day
// Heroku can have built on. When the site serves some other new script, the commit is built again for
// the other days Heroku can have built on, one at a time and its release day first, and stops at the first
// build that has the file name the site serves (the name is a hash of the file's content); the script
// must then equal that build byte for byte. Nothing is built again while a gate's build that counts is
// live. A gate counts for no day when the day it built for is not known exactly (an old gate that did not
// record its day and whose run crossed midnight) or is a day Heroku cannot have built on: its build is
// never accepted, and every day Heroku can have built on is a candidate. The time spent building is not
// taken from the wait. The day comes from the build's own release, not a config-only release made after it.
const releasedAt = Date.parse(build.created_at)
let herokuDays
try {
  herokuDays = herokuBuildDays(herokuPushStartedAt ?? releasedAt, releasedAt)
} catch (e) {
  fail('live build', e.message)
}
const plan = buildsToCompare(gateDays, herokuDays)
summary.herokuBuildDays = herokuDays
const expected = plan.gateCounts ? [{ day: gateDays[0], entry: gate.entry, what: 'the gated build' }] : []
const buildFailures = []
let rebuilt = false
// Builds the commit for Heroku's possible days one at a time, likeliest first, until one is the script the
// site serves. A build that fails is reported if no other build matches; it does not end the search.
async function buildAgain() {
  rebuilt = true
  for (const day of plan.rebuild) {
    say(`\n${SITE} serves ${seen}, not the gate's script: building ${short} for ${day}, a day Heroku can have built it on…`)
    const out = path.join(rec, `build-${day}`)
    const b = await run(`build-${day}`, 'node', [path.join(REPO, 'scripts', 'gate.mjs'), sha, '--build-only', '--out', out], { quiet: true, env: { KL_BUILD_DAY: day } })
    let built = null
    try {
      built = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'))
    } catch {
      // counted as a failed build below
    }
    if (b.status !== 0 || !built?.passed || !built.entry) {
      buildFailures.push(day)
      say(`WARN  build for ${day} — failed; see build-${day}.log`)
      continue
    }
    expected.push({ day, entry: built.entry, what: `the gated commit built for ${day}` })
    done(`build for ${day}`, `${built.entry.path}, sha256 ${built.entry.sha256.slice(0, 16)}…`)
    if (built.entry.path === seen) return
  }
}
say('\nwaiting for the live site to serve this build…')
let deadline = Date.now() + LIVE_WAIT_MS
let seen = null
for (;;) {
  try {
    seen = await liveEntry()
    let want = expected.find((e) => e.entry.path === seen)
    // A new script means Heroku's build; when nothing was pushed to Heroku the release is already live, and the
    // script it serves is the one to judge, though it is the one served before.
    if (!want && !rebuilt && (seen !== beforeEntry || herokuPushedNothing) && plan.rebuild.length) {
      const started = Date.now()
      await buildAgain()
      deadline += Date.now() - started
      want = expected.find((e) => e.entry.path === seen)
    }
    if (want) {
      const served = await sha256Of(`${SITE}${seen}`)
      if (served !== want.entry.sha256) fail('live build', `${seen} on ${SITE} has sha256 ${served.slice(0, 16)}…, ${want.what} ${want.entry.sha256.slice(0, 16)}…`)
      summary.liveBuild = { day: want.day, ...want.entry }
      done('live build', `${seen}, ${want.what} byte for byte${want.what === 'the gated build' ? '' : ` (the gate built for ${gateDays.join(' or ')}; the build stamps its day)`}`)
      break
    }
  } catch (e) {
    seen = `(no answer: ${e.message})`
  }
  if (Date.now() > deadline) {
    const known = expected.map((e) => `${e.entry.path} (${e.what})`).join(' or ') || 'no build made for a day Heroku can have built on'
    const failed = buildFailures.length ? `; the builds for ${buildFailures.join(', ')} failed` : ''
    fail('live build', `after ${LIVE_WAIT_MS / 60_000} minutes ${SITE} serves ${seen}, not ${known}${failed}`)
  }
  await new Promise((r) => setTimeout(r, 10_000))
}
summary.expected = expected.map(({ day, entry }) => ({ day, ...entry }))

// 8. The live checks, given time for the server's first own batch.
say('\nlive checks on the new release:')
const post = await run('smoke-after', 'node', [path.join(REPO, 'scripts', 'smoke-live.mjs'), '--url', SITE, '--wait', '420', '--json', path.join(rec, 'smoke-after.json')])
if (post.status !== 0) {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(rec, f), 'utf8')).results } catch { return [] } }
  const was = new Map(read('smoke-before.json').map((r) => [r.name, r.ok]))
  const failed = read('smoke-after.json').filter((r) => !r.ok)
  fail('live checks', failed.map((r) => `${r.name}: ${r.detail}${was.get(r.name) === false ? ' (also failed before the deploy)' : ''}`).join('; ') || 'see smoke-after.log')
}
done('live checks', 'every live check passes')

// 9. Production did not change under the checks: the release and the live script are still the ones checked. A
// rollback, another deploy or a config change during the live checks would otherwise pass them: they accept either
// build, and a config-only release restarts the app with other settings. Done before the log is read, so a crash
// during this step is in the log.
const final = await releases(RELEASES_READ)
const finalServed = final ? servedRelease(final) : null
if (!finalServed) {
  changedUnder = `Whether production still runs v${served.version} is not known: Heroku's releases could not be read again`
  fail('final check', `could not read which release Heroku serves after the checks${releasesProblem ? `: ${releasesProblem.slice(0, 160)}` : ''}`)
}
if (finalServed.version !== served.version) {
  changedUnder = `Production changed during the checks: Heroku serves ${releaseText(finalServed)}`
  fail('final check', `Heroku serves v${finalServed.version}, "${finalServed.description}", not v${served.version}, which was checked: production changed during the checks`)
}
try {
  const entryNow = await liveEntry()
  const bytesNow = entryNow ? await sha256Of(`${SITE}${entryNow}`) : null
  if (entryNow !== summary.liveBuild.path || bytesNow !== summary.liveBuild.sha256) {
    changedUnder = `Production changed during the checks: ${SITE} serves ${entryNow ?? 'no entry script'}`
    fail('final check', `${SITE} serves ${entryNow ?? 'no entry script'}${bytesNow ? ` (sha256 ${bytesNow.slice(0, 16)}…)` : ''}, not ${summary.liveBuild.path}, which was checked: production changed during the checks`)
  }
} catch (e) {
  changedUnder = `Whether production still serves the checked build is not known: ${SITE} could not be read again (${e.message})`
  fail('final check', `could not read the live entry script again: ${e.message}`)
}
done('final check', `v${finalServed.version} still serves ${summary.liveBuild.path}, byte for byte`)

// 10. The server's own log since the release, judged by scripts/serverLog.mjs, read last so that it covers the checks.
const logs = await run('heroku-logs', 'heroku', ['logs', '-a', APP, '-n', '1500'], { quiet: true })
// From when this code started running: a config-only release restarts it, and a crash before that restart counts.
const judged = judgeServerLog(logs, { since: Date.parse(since.created_at), release: since.version, served: served.version, servedAt: Date.parse(served.created_at) })
summary.logs = judged.summary
// A release Heroku made after the checked one, between the final check and this read (a config var set, a rollback,
// another deploy), or the start of one: Heroku logs "Deploy <commit>" or "Set FOO config vars" ahead of its release line.
if (judged.newerRelease || judged.laterChange) {
  const what = judged.newerRelease ? `Heroku made v${judged.newerRelease} after v${served.version}` : `Heroku logged "${judged.laterChange}" after v${served.version}`
  changedUnder = `Production changed during the checks: ${what}`
  fail('server log', `the log shows ${what}, the release checked: production changed during the checks`)
}
for (const n of judged.notes) say(`NOTE  server log — ${n}`)
for (const why of judged.incomplete) say(`WARN  server log — not read in full: ${why}`)
if (judged.crashed) {
  // Without a start of this code's process in the log, the crash cannot be told from one of the code before it.
  const whose = judged.crashUncertain
    ? `. The log does not show this code's process running on that dyno before the crash, so it may be of the code the release replaced (a crash while it was stopping): read heroku-logs.log before rolling back`
    : ''
  fail('server log', `the app crashed after the release: ${judged.crashed.slice(0, 200)}${whose}`)
}
if (judged.errors.length) {
  say(`WARN  server log — ${judged.errors.length} error line${judged.errors.length === 1 ? '' : 's'} since the release; read ${judged.errors.length === 1 ? 'it' : 'them'} in heroku-logs.log:`)
  for (const l of judged.errors.slice(0, 5)) say(`        ${l.slice(0, 220)}`)
} else if (!judged.incomplete.length) {
  done('server log', `${judged.log.lines.length} line${judged.log.lines.length === 1 ? '' : 's'} since the release, no errors`)
}

summary.outcome = judged.tail ? `deployed, ${judged.tail}` : 'deployed'
save()
if (judged.incomplete.length) {
  // Not a pass: with the log not read in full, a crash of this code may be missing from it.
  say(`\nDEPLOYED ${short} as v${served.version} on ${SITE}, NOT VERIFIED: the server log could not be read in full, so a crash`)
  say(`of this code may be missing from it. Read heroku logs -a ${APP} (and heroku ps -a ${APP}) before calling this done. Record: ${rec}`)
  process.exit(2)
}
say(`\nDEPLOYED ${short} as v${served.version} on ${SITE}${judged.tail ? `, ${judged.tail}` : ''}. Record: ${rec}`)
