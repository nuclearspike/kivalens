import { describe, expect, it } from 'vitest'
import { commitRelease, rollbackTarget, servedRelease } from '../../scripts/herokuReleases.mjs'

// The fields scripts/deploy.mjs reads from `heroku releases --json` (as the CLI answered on 2026-12-04).
type Release = { version: number; status: string; current: boolean; eligible_for_rollback?: boolean; slug: { id: string } | null; description: string }
const SHA = '59d94cd6'.padEnd(40, '0')
const rel = (version: number, slug: string | null, description: string, status = 'succeeded', current = false): Release => ({
  version,
  status,
  current,
  eligible_for_rollback: status === 'succeeded',
  slug: slug ? { id: slug } : null,
  description,
})

describe('the release production serves', () => {
  it('is the one Heroku marks current, not a newer release that failed', () => {
    const list = [rel(705, 's5', 'Deploy 0badc0de', 'failed'), rel(704, 's4', 'Deploy 4444aaaa', 'succeeded', true)]
    expect(servedRelease(list)?.version).toBe(704)
  })

  it('is the newest that succeeded when none is marked current', () => {
    expect(servedRelease([rel(705, 's5', 'Deploy 0badc0de', 'failed'), rel(704, 's4', 'Deploy 4444aaaa')])?.version).toBe(704)
    expect(servedRelease([rel(705, 's5', 'Deploy 0badc0de', 'failed')])).toBeNull()
  })
})

describe('the release a failed deploy goes back to', () => {
  it('skips a config-only release that runs the failed code', () => {
    // v722 is this commit's build, v723 a config var set after it; v721 a config var set on v720's code.
    const history = [rel(723, 'new', 'Set FOO config vars', 'succeeded', true), rel(722, 'new', `Deploy ${SHA.slice(0, 8)}`), rel(721, 'old', 'Set BAR config vars'), rel(720, 'old', 'Deploy 7777aaaa')]
    expect(rollbackTarget(history, history[0])?.version).toBe(721)
    expect(rollbackTarget(history, history[1])?.version).toBe(721)
  })

  it('never names the release being checked, or a config-only release of its code below it', () => {
    const history = [rel(722, 'new', `Deploy ${SHA.slice(0, 8)}`, 'succeeded', true), rel(721, 'new', 'Set FOO config vars'), rel(719, 'old', 'Deploy 7777aaaa')]
    expect(rollbackTarget(history, history[0])?.version).toBe(719)
  })

  it('passes over failed releases, however many, and releases that cannot be rolled back to or run no slug', () => {
    const failed = Array.from({ length: 11 }, (_, i) => rel(721 - i, `f${i}`, `Deploy f00d${i}`, 'failed'))
    const history = [rel(722, 'new', `Deploy ${SHA.slice(0, 8)}`, 'succeeded', true), ...failed, { ...rel(710, 'x', 'Deploy 1010aaaa'), eligible_for_rollback: false }, rel(709, null, 'Add papertrail'), rel(708, 'old', 'Deploy 8888aaaa')]
    expect(rollbackTarget(history, history[0])?.version).toBe(708)
  })

  it('is none when no older release succeeded with other code', () => {
    const history = [rel(722, 'new', `Deploy ${SHA.slice(0, 8)}`, 'succeeded', true), rel(721, 'new', 'Set FOO config vars'), rel(720, 'old', 'Deploy 7777aaaa', 'failed')]
    expect(rollbackTarget(history, history[0])).toBeNull()
  })
})

describe('the newest release, read after the push', () => {
  const build = (version: number, current = true) => rel(version, 'new', `Deploy ${SHA.slice(0, 8)}`, 'succeeded', current)

  it('is accepted when it is the commit’s new build', () => {
    const r = commitRelease([build(723), rel(722, 'old', 'Deploy 7777aaaa')], SHA, { previousVersion: 722, pushedNothing: false })
    expect(r.newest?.version).toBe(723)
    expect(r.build?.version).toBe(723)
  })

  it('is accepted when a config-only release made after the build runs its code', () => {
    const list = [rel(724, 'new', 'Set FOO config vars', 'succeeded', true), build(723, false), rel(722, 'old', 'Deploy 7777aaaa')]
    const r = commitRelease(list, SHA, { previousVersion: 722, pushedNothing: false })
    expect(r.newest?.version).toBe(724)
    expect(r.build?.version).toBe(723)
    // A retry, nothing pushed: the config-only release was made before this deploy, and is checked all the same.
    expect(commitRelease(list, SHA, { previousVersion: 724, pushedNothing: true }).newest?.version).toBe(724)
  })

  it('is refused when it runs other code, though the commit was built before', () => {
    const list = [rel(724, 'other', 'Deploy 9999aaaa', 'succeeded', true), build(723, false)]
    expect(commitRelease(list, SHA, { previousVersion: 723, pushedNothing: false }).problem).toBe(
      'the newest release is v724, "Deploy 9999aaaa", not this commit\'s code (its build is v723)',
    )
  })

  it('is refused when Heroku made no release, or only one that predates the deploy', () => {
    expect(commitRelease([rel(722, 'old', 'Deploy 7777aaaa', 'succeeded', true)], SHA, { previousVersion: 722, pushedNothing: false }).problem).toBe('Heroku made no new release')
    // A config var set while the push made no release: newer than the deploy's start, but it runs the old build.
    const list = [rel(724, 'new', 'Set FOO config vars', 'succeeded', true), build(723, false)]
    expect(commitRelease(list, SHA, { previousVersion: 723, pushedNothing: false }).problem).toBe('Heroku made no new release; its build of 59d94cd6, v723, predates this deploy')
  })

  it('is refused when it has no slug to compare and does not name the commit', () => {
    const list = [rel(724, null, 'Set FOO config vars', 'succeeded', true), { ...build(723, false), slug: null }]
    expect(commitRelease(list, SHA, { previousVersion: 722, pushedNothing: false }).problem).toMatch(/^the newest release is v724/)
  })
})
