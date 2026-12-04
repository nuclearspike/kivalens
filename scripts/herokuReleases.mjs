// Reading Heroku's releases (`heroku releases --json`, newest first) for scripts/deploy.mjs: which one production
// serves, which one a failed deploy goes back to, and whether the newest one runs the deployed commit.
//
// A release runs the slug (the compiled code) it names. A config-only release (a config var, an add-on) keeps the
// slug of the release before it and names no commit in its description, so the slug, not the description, says
// which code a release runs. Only a build release's description names its commit ("Deploy 3f4f3445").

export const slugOf = (r) => r?.slug?.id ?? null

// The release Heroku serves: the one it marks current, or, when none is marked, the newest that succeeded.
// A failed release is never served.
export function servedRelease(list) {
  return list.find((r) => r.current === true) ?? list.find((r) => r.status === 'succeeded') ?? null
}

// The release to roll back to from `from`: the newest older one that succeeded, can be rolled back to, and runs other
// code. A release without a slug runs no code that can be named, so it is never offered.
export function rollbackTarget(history, from) {
  return (
    history.find(
      (r) =>
        r.version < from.version &&
        r.status === 'succeeded' &&
        r.eligible_for_rollback !== false &&
        slugOf(r) !== null &&
        slugOf(r) !== slugOf(from),
    ) ?? null
  )
}

// Whether the newest release runs `sha`, read after the push. `previousVersion` is the newest release before the
// deploy; `pushedNothing` says Heroku already had the commit, so its build was made before this deploy.
// Returns { newest, build } when it does, else { problem, note }: the failure, and what it says of Heroku's release.
export function commitRelease(list, sha, { previousVersion, pushedNothing }) {
  const newest = list[0]
  if (!newest || (newest.version === previousVersion && !pushedNothing)) {
    return { problem: 'Heroku made no new release', note: 'Heroku shows no new release for it' }
  }
  const short = sha.slice(0, 8)
  const build = list.find((r) => String(r.description).includes(sha.slice(0, 7)))
  if (!build || (newest !== build && (slugOf(build) === null || slugOf(newest) !== slugOf(build)))) {
    return {
      problem: `the newest release is v${newest.version}, "${newest.description}", not this commit's code${build ? ` (its build is v${build.version})` : ''}`,
      note: `the newest release, v${newest.version}, is not this commit's code`,
    }
  }
  if (!pushedNothing && build.version <= previousVersion) {
    return {
      problem: `Heroku made no new release; its build of ${short}, v${build.version}, predates this deploy`,
      note: `Heroku's build of it, v${build.version}, predates this deploy`,
    }
  }
  return { newest, build }
}
