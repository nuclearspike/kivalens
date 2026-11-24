// How a deploy pushes. Paul, 2026-11-20: "all worktrees should merge to main before pushing". GitHub's
// and Heroku's master take work only from local master, after it was merged there, and the pre-push hook
// (~/.git-hooks/pre-push) refuses every other source for master, a bare commit id included. So a deploy
// pushes local master, and only while local master is the commit it gated, which it holds still while it
// pushes (holdBranch).
import fs from 'node:fs'
import path from 'node:path'

/** The `git push` arguments for one remote: the local branch by name, which the hook accepts; a commit id it refuses. */
export function pushArgs(remote, branch) {
  return ['push', remote, `refs/heads/${branch}:refs/heads/${branch}`]
}

/** Why local `branch` cannot go out as this deploy of `sha`; null when it is exactly that commit. */
export function localBranchProblem(localSha, sha, branch) {
  if (!localSha) return `there is no local ${branch}`
  if (localSha !== sha) {
    return `local ${branch} is at ${localSha.slice(0, 8)}, not ${sha.slice(0, 8)}. Merge the commit into ${branch} in the main checkout first: a deploy pushes local ${branch}`
  }
  return null
}

/**
 * Holds `branch` still while a deploy pushes it, by taking git's own lock for the ref: refs/heads/<branch>.lock in
 * the repository's common directory. Every git command that moves a branch creates that file first, so a commit,
 * merge or reset of the branch in any checkout of the repository fails ("Unable to create ... .lock: File exists")
 * instead of changing what the push sends; reading the branch, which is all a push does with it, is unaffected.
 * Throws with code EEXIST when git, or another deploy, holds it already. Only the files ref store keeps these locks,
 * so another store is refused rather than left unheld. Returns the release, which is safe to call more than once.
 */
export function holdBranch(commonDir, branch, refFormat) {
  if (refFormat !== 'files') throw new Error(`this repository stores refs as ${refFormat || 'unknown'}; holding ${branch} needs the files store`)
  const lock = path.join(commonDir, 'refs', 'heads', `${branch}.lock`)
  fs.writeFileSync(lock, '', { flag: 'wx' })
  let held = true
  return () => {
    if (!held) return
    held = false
    fs.rmSync(lock, { force: true })
  }
}
