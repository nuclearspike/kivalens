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

/**
 * Stops a command and everything it started: the command runs as the leader of its own process group (spawn with
 * detached), and git push starts helpers (git-remote-https) that can outlive it while holding its output open.
 * Sends SIGTERM to the group, SIGKILL once graceMs have passed, and resolves when no process of the group is left,
 * or 2 s after the SIGKILL in any case, with whether the group is gone.
 */
export async function stopGroup(pid, graceMs = 10_000) {
  const alive = () => {
    try {
      process.kill(-pid, 0)
      return true
    } catch {
      return false
    }
  }
  const signal = (sig) => {
    try {
      process.kill(-pid, sig)
    } catch {
      // the group is already gone
    }
  }
  const waitGone = async (ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (!alive()) return true
    return !alive()
  }
  if (!alive()) return true
  signal('SIGTERM')
  if (await waitGone(graceMs)) return true
  signal('SIGKILL')
  return waitGone(2_000)
}

/**
 * Releases a held branch when the deploy is stopped by a signal (Ctrl-C, a kill, a closed terminal), which never
 * runs the process's exit handlers. The push under way, with any helper it started, is stopped first (stopGroup),
 * since releasing master while any of it still runs would let master move under that push. Then onStopped reports
 * and exits. onSignal runs at once, so the caller can stop starting work. Returns the function that removes the
 * handlers once the branch is released normally. A SIGKILL of the deploy itself cannot be caught: the lock then stays, and git names it in the next refusal.
 */
export function releaseOnSignals({ release, activeChild, onStopped, onSignal = () => {}, graceMs = 10_000, signals = ['SIGINT', 'SIGTERM', 'SIGHUP'], stop = stopGroup }) {
  let stopping = false
  const handler = (signal) => {
    if (stopping) return
    stopping = true
    // Synchronous, before anything is awaited: the deploy starts no further push from here on.
    onSignal(signal)
    const child = activeChild()
    // The push leads its own process group (deploy.mjs run with group), so the group is stopped, helpers included.
    void (child?.pid ? stop(child.pid, graceMs) : Promise.resolve(true)).then((gone) => {
      // A group that outlived SIGKILL may still read master, so it stays held; onStopped says which.
      if (gone) release()
      onStopped(signal, gone)
    })
  }
  for (const signal of signals) process.on(signal, handler)
  return () => {
    for (const signal of signals) process.off(signal, handler)
  }
}
