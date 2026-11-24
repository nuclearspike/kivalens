import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { holdBranch, localBranchProblem, pushArgs } from '../../scripts/deployPush.mjs'

// Paul, 2026-11-20: work reaches master on GitHub and Heroku only from local master. The pre-push hook
// judges a push by its source ref, and scripts/deploy.mjs once pushed `<sha>:refs/heads/master`, which
// the hook refuses, so no deploy could get past it.

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

describe('a deploy pushes', () => {
  it('local master by name, never a commit id', () => {
    expect(pushArgs('origin', 'master')).toEqual(['push', 'origin', 'refs/heads/master:refs/heads/master'])
  })

  it('only while local master is the gated commit', () => {
    expect(localBranchProblem(A, A, 'master')).toBeNull()
    expect(localBranchProblem(B, A, 'master')).toMatch(/^local master is at bbbbbbbb, not aaaaaaaa\. Merge the commit into master in the main checkout first/)
    expect(localBranchProblem(null, A, 'master')).toBe('there is no local master')
  })

  // What a pre-push hook is told for each refspec: the hook sees the source as typed.
  it('with a source a pre-push hook sees as refs/heads/master', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-deploy-push-'))
    try {
      const run = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      run(dir, 'init', '-q', '--bare', 'remote.git')
      const work = path.join(dir, 'work')
      fs.mkdirSync(work)
      run(work, 'init', '-q', '-b', 'master')
      run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'a')
      const hooks = path.join(dir, 'hooks')
      fs.mkdirSync(hooks)
      const seen = path.join(dir, 'seen')
      fs.writeFileSync(path.join(hooks, 'pre-push'), `#!/bin/sh\ncat >> "${seen}"\nexit 1\n`, { mode: 0o755 })
      const push = (...a: string[]) => {
        try {
          run(work, '-c', `core.hooksPath=${hooks}`, ...a)
        } catch {
          // the hook refuses every push; only what it was told matters here
        }
      }
      const sha = run(work, 'rev-parse', 'HEAD').trim()
      push('push', '../remote.git', `${sha}:refs/heads/master`)
      push(...pushArgs('../remote.git', 'master'))
      const sources = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => l.split(' ')[0])
      expect(sources).toEqual([sha, 'refs/heads/master'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // Codex, 2026-11-24: checked, then pushed by name, master could move in between and the push send it.
  it('holding local master still, so the push sends the commit it checked whatever another checkout does', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-deploy-hold-'))
    try {
      const run = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      const ident = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
      run(dir, 'init', '-q', '--bare', 'remote.git')
      const work = path.join(dir, 'work')
      fs.mkdirSync(work)
      run(work, 'init', '-q', '-b', 'master')
      run(work, ...ident, 'commit', '-q', '--allow-empty', '-m', 'a')
      const gated = run(work, 'rev-parse', 'HEAD').trim()
      run(work, 'branch', 'next')
      run(work, 'checkout', '-q', 'next')
      run(work, ...ident, 'commit', '-q', '--allow-empty', '-m', 'b')
      const other = run(work, 'rev-parse', 'HEAD').trim()
      run(work, 'checkout', '-q', 'master')
      const common = path.resolve(work, run(work, 'rev-parse', '--git-common-dir').trim())
      const release = holdBranch(common, 'master', run(work, 'rev-parse', '--show-ref-format').trim())
      // Another session tries to move master: every way fails while it is held.
      expect(() => run(work, 'update-ref', 'refs/heads/master', other)).toThrow(/master\.lock/)
      expect(() => run(work, 'merge', '-q', '--ff-only', 'next')).toThrow()
      expect(() => holdBranch(common, 'master', 'files')).toThrow(expect.objectContaining({ code: 'EEXIST' }))
      expect(run(work, 'rev-parse', 'master').trim()).toBe(gated)
      // This machine's own pre-push hook is not under test here (it would inspect a push to a stranger's remote).
      run(work, '-c', `core.hooksPath=${path.join(dir, 'no-hooks')}`, ...pushArgs('../remote.git', 'master'))
      expect(run(path.join(dir, 'remote.git'), 'rev-parse', 'master').trim()).toBe(gated)
      release()
      release()
      run(work, 'update-ref', 'refs/heads/master', other)
      expect(run(work, 'rev-parse', 'master').trim()).toBe(other)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refusing to deploy from a ref store that keeps no lock files', () => {
    expect(() => holdBranch('/nowhere', 'master', 'reftable')).toThrow(/reftable/)
  })

  // Codex, 2026-11-24: only an exit handler released the lock, and a signal runs none, so Ctrl-C during a push left
  // master.lock behind; and the push itself was left running.
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])('releasing master when %s stops a deploy mid-push, after stopping the push', async (signal) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-deploy-signal-'))
    try {
      execFileSync('git', ['init', '-q', '-b', 'master', dir])
      const helper = path.resolve(__dirname, '../../scripts/deployPush.mjs')
      const script = path.join(dir, 'deploy-stand-in.mjs')
      fs.writeFileSync(script, `
        import { spawn } from 'node:child_process'
        import fs from 'node:fs'
        import { holdBranch, releaseOnSignals } from ${JSON.stringify(helper)}
        const release = holdBranch(${JSON.stringify(path.join(dir, '.git'))}, 'master', 'files')
        const push = spawn('sleep', ['30'])
        releaseOnSignals({ release, activeChild: () => push, onStopped: (s) => { fs.writeFileSync(${JSON.stringify(path.join(dir, 'stopped'))}, s + ' ' + push.pid); process.exit(1) } })
        console.log('pushing')
      `)
      const deploy = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
      await new Promise<void>((resolve) => deploy.stdout.once('data', () => resolve()))
      expect(fs.existsSync(path.join(dir, '.git/refs/heads/master.lock'))).toBe(true)
      const exited = new Promise<number | null>((resolve) => deploy.once('exit', (code) => resolve(code)))
      deploy.kill(signal as NodeJS.Signals)
      expect(await exited).toBe(1)
      const [stoppedBy, pushPid] = fs.readFileSync(path.join(dir, 'stopped'), 'utf8').split(' ')
      expect(stoppedBy).toBe(signal)
      expect(fs.existsSync(path.join(dir, '.git/refs/heads/master.lock'))).toBe(false)
      expect(() => process.kill(Number(pushPid), 0)).toThrow()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

