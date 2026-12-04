// Reading Heroku's releases (`heroku releases --json`, newest first) for scripts/deploy.mjs: which one production
// serves, whether that runs the deployed commit, since when, and which release a failed deploy goes back to.
//
// A release runs the slug (the compiled code) it names. Only a build release names its commit, in the description
// Heroku gives a git push's build ("Deploy 3f4f3445"). A config-only release ("Set FOO config vars") and a rollback
// ("Rollback to v721") run the slug of an earlier release, so the slug, not the description, says which code runs.

export const slugOf = (r) => r?.slug?.id ?? null

const BUILD = /^Deploy ([0-9a-f]{7,40})$/
// The commit a build release names, or null for any other release (a config var whose name holds hex is not a build).
export const builtCommit = (r) => BUILD.exec(String(r?.description ?? ''))?.[1] ?? null
const buildOf = (sha) => (r) => {
  const c = builtCommit(r)
  return c !== null && sha.startsWith(c)
}

// The release Heroku serves: the one it marks current. None when a read marks none: a partial read, guessed from, could
// name an older release (the newest that succeeded in what came back).
export function servedRelease(list) {
  return list.find((r) => r.current === true) ?? null
}

// Two reads of the release list as one, newest first: a later, shorter read must not drop what an earlier one saw.
export function mergeReleases(...lists) {
  const byVersion = new Map()
  for (const list of lists) for (const r of list ?? []) byVersion.set(r.version, r)
  return [...byVersion.values()].sort((a, b) => b.version - a.version)
}

// The slugs of every build of `sha` in `history`: the commit's own code, however often it was built.
export const slugsOfCommit = (history, sha) => new Set(history.filter(buildOf(sha)).map(slugOf).filter((s) => s !== null))

// The release to roll back to from `from`: the newest older one that succeeded, can be rolled back to, and runs other
// code than `from` and than any slug in `exclude` (every build of the failed commit). A release without a slug runs no
// code that can be named, so it is never offered.
export function rollbackTarget(history, from, exclude = new Set()) {
  return (
    history.find(
      (r) =>
        r.version < from.version &&
        r.status === 'succeeded' &&
        r.eligible_for_rollback !== false &&
        slugOf(r) !== null &&
        slugOf(r) !== slugOf(from) &&
        !exclude.has(slugOf(r)),
    ) ?? null
  )
}

// The release where the code `served` runs started running: the oldest succeeded release in the unbroken run of
// releases with its slug, below it (a config-only release restarts the same code; the run began before it).
export function codeSince(history, served) {
  let start = served
  for (const r of history) {
    if (r.version >= served.version || r.status !== 'succeeded') continue
    if (slugOf(r) === null || slugOf(r) !== slugOf(served)) break
    start = r
  }
  return start
}

// Whether production runs `sha`, from `after`, Heroku's releases read after the push: what Heroku serves is taken from
// that read alone, never from an earlier one. `history` (that read merged with earlier ones) is where the commit's
// builds and the start of the served code are looked up. `previousVersion` is the newest release before the deploy;
// `pushedNothing` says Heroku already had the commit, so the build it serves may predate the deploy. `liveVersion` is
// the release Heroku marked current before the push: what it serves after can only be that or newer, since a rollback
// is itself a new release.
// Returns { served, build, since }: the release production serves, the build of this commit whose slug it runs, and
// the release that code started running at. Otherwise { problem, note }: the failure, and what it says of the release.
export function commitRelease(after, sha, { previousVersion, pushedNothing, liveVersion = null, history = after }) {
  const newest = after[0]
  if (!newest) return { problem: "Heroku's releases came back empty after the push", note: "Heroku's releases could not be read after it" }
  if (newest.version < previousVersion) {
    return { problem: `Heroku's releases read after the push end at v${newest.version}, older than v${previousVersion} read before it`, note: "Heroku's releases could not be read in full after it" }
  }
  if (newest.version === previousVersion && !pushedNothing) {
    return { problem: 'Heroku made no new release', note: 'Heroku shows no new release for it' }
  }
  const short = sha.slice(0, 8)
  const isBuild = buildOf(sha)
  const served = servedRelease(after)
  if (served && liveVersion !== null && served.version < liveVersion) {
    return {
      problem: `Heroku's releases read after the push mark v${served.version} current, older than v${liveVersion} marked current before it`,
      note: "Heroku's releases read after it were out of date",
    }
  }
  const servedText = served ? `v${served.version}, "${served.description}"` : 'no release Heroku marks current'
  const ours = history.find(isBuild)
  // A build of the commit newer than what Heroku serves: this push's build, or one an earlier deploy left running, that
  // failed, is not done, or is not what Heroku serves: a failed one is named first, then one not done.
  const newer = history.filter((r) => isBuild(r) && (!served || r.version > served.version))
  const unserved = newer.find((r) => r.status === 'failed') ?? newer.find((r) => r.status !== 'succeeded') ?? newer[0]
  if (unserved) {
    return unserved.status === 'succeeded'
      ? { problem: `v${unserved.version}, Heroku's build of ${short}, succeeded but Heroku serves ${servedText}`, note: `Heroku serves ${servedText}, not its build v${unserved.version}` }
      : { problem: `v${unserved.version}, Heroku's build of ${short}, is ${unserved.status}`, note: `its release v${unserved.version} is ${unserved.status}, so Heroku serves ${servedText}` }
  }
  const build = served && (isBuild(served) ? served : slugOf(served) === null ? null : history.find((r) => isBuild(r) && slugOf(r) === slugOf(served)))
  if (!build) {
    return {
      problem: `Heroku serves ${servedText}, not this commit's code${ours ? ` (its newest build is v${ours.version}, ${ours.status})` : ` (none of the last ${history.length} releases is a build of ${short})`}`,
      note: `Heroku serves ${servedText}, not this commit's code`,
    }
  }
  if (!pushedNothing && build.version <= previousVersion) {
    return {
      problem: `Heroku made no new release of ${short}; the build of it Heroku serves, v${build.version}, predates this deploy`,
      note: `the build of it Heroku serves, v${build.version}, predates this deploy`,
    }
  }
  return { served, build, since: codeSince(history, served) }
}
