import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { holdBranch, localBranchProblem, pushArgs, releaseOnSignals, stopGroup } from '../../scripts/deployPush.mjs'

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
  // master.lock behind; then (round 3) a helper the push started could outlive it holding its output, so the lock was
  // never released, or released while the helper still ran.
  const standIn = (dir: string, pushCommand: string) => {
    const helper = path.resolve(__dirname, '../../scripts/deployPush.mjs')
    const script = path.join(dir, 'deploy-stand-in.mjs')
    fs.writeFileSync(script, `
      import { spawn } from 'node:child_process'
      import fs from 'node:fs'
      import { holdBranch, releaseOnSignals } from ${JSON.stringify(helper)}
      const release = holdBranch(${JSON.stringify(path.join(dir, '.git'))}, 'master', 'files')
      const push = spawn('sh', ['-c', ${JSON.stringify(pushCommand)}], { cwd: ${JSON.stringify(dir)}, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      releaseOnSignals({ release, activeChild: () => push, graceMs: 500, onStopped: (s) => { fs.writeFileSync(${JSON.stringify(path.join(dir, 'stopped'))}, s); process.exit(1) } })
      const wait = () => fs.existsSync(${JSON.stringify(path.join(dir, 'helper.pid'))}) ? console.log('pushing') : setTimeout(wait, 20)
      wait()
    `)
    return script
  }
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  it.each([
    ['SIGINT', 'a push with a helper', 'sleep 30 & echo $! > helper.pid; wait'],
    ['SIGTERM', 'a push with a helper', 'sleep 30 & echo $! > helper.pid; wait'],
    ['SIGHUP', 'a push with a helper', 'sleep 30 & echo $! > helper.pid; wait'],
    ['SIGINT', 'a push that has exited while its helper still holds its output', 'sleep 30 & echo $! > helper.pid; exit 0'],
    ['SIGINT', 'a push that ignores SIGTERM', "trap '' TERM; sleep 30 & echo $! > helper.pid; wait"],
  ])('releasing master when %s stops a deploy during %s, once the push and its helpers are stopped', async (signal, _what, command) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-deploy-signal-'))
    let helperPid = 0
    try {
      execFileSync('git', ['init', '-q', '-b', 'master', dir])
      const deploy = spawn(process.execPath, [standIn(dir, command)], { stdio: ['ignore', 'pipe', 'inherit'] })
      await new Promise<void>((resolve) => deploy.stdout.once('data', () => resolve()))
      helperPid = Number(fs.readFileSync(path.join(dir, 'helper.pid'), 'utf8'))
      expect(fs.existsSync(path.join(dir, '.git/refs/heads/master.lock'))).toBe(true)
      const exited = new Promise<number | null>((resolve) => deploy.once('exit', (code) => resolve(code)))
      deploy.kill(signal as NodeJS.Signals)
      expect(await exited).toBe(1)
      expect(fs.readFileSync(path.join(dir, 'stopped'), 'utf8')).toBe(signal)
      expect(fs.existsSync(path.join(dir, '.git/refs/heads/master.lock'))).toBe(false)
      expect(alive(helperPid)).toBe(false)
    } finally {
      if (helperPid && alive(helperPid)) process.kill(helperPid, 'SIGKILL')
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stopping a whole process group, and saying when none is left', async () => {
    const leader = spawn('sh', ['-c', 'sleep 30 & sleep 30 & wait'], { detached: true, stdio: 'ignore' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await stopGroup(leader.pid!, 500)).toBe(true)
    expect(() => process.kill(-leader.pid!, 0)).toThrow()
    expect(await stopGroup(leader.pid!, 500)).toBe(true)
  })

  // Codex, 2026-12-01 (round 6): git's HTTPS helper can read master again later, so a push group that could not be
  // stopped must keep master held; the signal path released it anyway.
  it('keeping master held when a push could not be stopped, and saying so', async () => {
    let released = 0
    let stopped: [string, boolean] | null = null
    const remove = releaseOnSignals({
      release: () => { released++ },
      activeChild: () => ({ pid: 999_999 }) as never,
      onStopped: (signal: string, gone: boolean) => { stopped = [signal, gone] },
      stop: async () => false,
      signals: ['SIGUSR2'],
    })
    try {
      process.emit('SIGUSR2' as never, 'SIGUSR2' as never)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(released).toBe(0)
      expect(stopped).toEqual(['SIGUSR2', false])
    } finally {
      remove()
    }
  })
})

