import { describe, expect, it } from 'vitest'
import { builtCommit, codeSince, commitRelease, mergeReleases, rollbackTarget, servedRelease, slugsOfCommit } from '../../scripts/herokuReleases.mjs'

// The fields scripts/deploy.mjs reads from `heroku releases --json` (as the CLI answered on 2026-12-04).
type Release = { version: number; status: string; current: boolean; eligible_for_rollback?: boolean; slug: { id: string } | null; description: string; created_at?: string }
const SHA = '59d94cd6'.padEnd(40, '0')
const DEPLOY = `Deploy ${SHA.slice(0, 8)}`
const rel = (version: number, slug: string | null, description: string, status = 'succeeded', current = false): Release => ({
  version,
  status,
  current,
  eligible_for_rollback: status === 'succeeded',
  slug: slug ? { id: slug } : null,
  description,
})

describe('a build of a commit', () => {
  it('is a release Heroku describes as its git push build, never a config var whose name holds hex', () => {
    expect(builtCommit(rel(1, 's', 'Deploy 3f4f3445'))).toBe('3f4f3445')
    expect(builtCommit(rel(1, 's', `Set ABC${SHA.slice(0, 8)} config vars`))).toBeNull()
    expect(builtCommit(rel(1, 's', 'Rollback to v721'))).toBeNull()
  })
})

describe('the release production serves', () => {
  it('is the one Heroku marks current, not a newer release that failed', () => {
    const list = [rel(705, 's5', 'Deploy 0badc0de', 'failed'), rel(704, 's4', 'Deploy 4444aaaa', 'succeeded', true)]
    expect(servedRelease(list)?.version).toBe(704)
  })

  it('is none when the read marks none current, never a guess from what came back', () => {
    expect(servedRelease([rel(705, 's5', 'Deploy 0badc0de', 'failed'), rel(704, 's4', 'Deploy 4444aaaa')])).toBeNull()
  })
})

describe('two reads of the releases', () => {
  it('keep what the first saw past the end of the second, and take the second’s word on what both saw', () => {
    const before = [rel(720, 'a', 'Deploy aaaaaaaa', 'succeeded', true), rel(719, 'z', 'Deploy 19191919')]
    const after = [rel(721, 'n', DEPLOY, 'succeeded', true), rel(720, 'a', 'Deploy aaaaaaaa')]
    const merged = mergeReleases(before, after)
    expect(merged.map((r) => r.version)).toEqual([721, 720, 719])
    expect(merged[1].current).toBe(false)
  })
})

describe('the release a failed deploy goes back to', () => {
  it('skips a config-only release that runs the failed code', () => {
    // v722 is this commit's build, v723 a config var set after it; v721 a config var set on v720's code.
    const history = [rel(723, 'new', 'Set FOO config vars', 'succeeded', true), rel(722, 'new', DEPLOY), rel(721, 'old', 'Set BAR config vars'), rel(720, 'old', 'Deploy 7777aaaa')]
    expect(rollbackTarget(history, history[0])?.version).toBe(721)
    expect(rollbackTarget(history, history[1])?.version).toBe(721)
  })

  it('never names the release being checked, or a config-only release of its code below it', () => {
    const history = [rel(722, 'new', DEPLOY, 'succeeded', true), rel(721, 'new', 'Set FOO config vars'), rel(719, 'old', 'Deploy 7777aaaa')]
    expect(rollbackTarget(history, history[0])?.version).toBe(719)
  })

  it('never names another build of the same commit', () => {
    const history = [rel(724, 'a', 'Rollback to v721', 'succeeded', true), rel(722, 'b', DEPLOY), rel(721, 'a', DEPLOY), rel(720, 'old', 'Deploy 7777aaaa')]
    expect(rollbackTarget(history, history[0], slugsOfCommit(history, SHA))?.version).toBe(720)
    expect(rollbackTarget(history, history[0])?.version).toBe(722)
  })

  it('passes over failed releases, however many, and releases that cannot be rolled back to or run no slug', () => {
    const failed = Array.from({ length: 11 }, (_, i) => rel(721 - i, `f${i}`, `Deploy f00d${i}`, 'failed'))
    const history = [rel(722, 'new', DEPLOY, 'succeeded', true), ...failed, { ...rel(710, 'x', 'Deploy 1010aaaa'), eligible_for_rollback: false }, rel(709, null, 'Add papertrail'), rel(708, 'old', 'Deploy 8888aaaa')]
    expect(rollbackTarget(history, history[0])?.version).toBe(708)
  })

  it('is none when no older release succeeded with other code', () => {
    const history = [rel(722, 'new', DEPLOY, 'succeeded', true), rel(721, 'new', 'Set FOO config vars'), rel(720, 'old', 'Deploy 7777aaaa', 'failed')]
    expect(rollbackTarget(history, history[0])).toBeNull()
  })
})

describe('when the code production runs started running', () => {
  it('is the build a config-only release restarted, past a failed release between them', () => {
    const history = [rel(724, 'new', 'Set FOO config vars', 'succeeded', true), rel(723, 'other', 'Deploy 9999aaaa', 'failed'), rel(722, 'new', DEPLOY), rel(721, 'old', 'Deploy 7777aaaa')]
    expect(codeSince(history, history[0]).version).toBe(722)
  })

  it('is the rollback that brought it back, not the build it went back to', () => {
    const history = [rel(723, 'a', 'Rollback to v721', 'succeeded', true), rel(722, 'b', 'Deploy 9999aaaa'), rel(721, 'a', DEPLOY)]
    expect(codeSince(history, history[0]).version).toBe(723)
  })
})

describe('production after the push', () => {
  it('runs the commit’s new build', () => {
    const r = commitRelease([rel(723, 'new', DEPLOY, 'succeeded', true), rel(722, 'old', 'Deploy 7777aaaa')], SHA, { previousVersion: 722, pushedNothing: false })
    expect([r.served?.version, r.build?.version, r.since?.version]).toEqual([723, 723, 723])
  })

  it('runs it through a config-only release made after the build, from the build on', () => {
    const list = [rel(724, 'new', 'Set FOO config vars', 'succeeded', true), rel(723, 'new', DEPLOY), rel(722, 'old', 'Deploy 7777aaaa')]
    const r = commitRelease(list, SHA, { previousVersion: 722, pushedNothing: false })
    expect([r.served?.version, r.build?.version, r.since?.version]).toEqual([724, 723, 723])
    // A retry, nothing pushed: the config-only release was made before this deploy, and is checked all the same.
    expect(commitRelease(list, SHA, { previousVersion: 724, pushedNothing: true }).served?.version).toBe(724)
  })

  it('runs it on a retry though a newer release of other code failed', () => {
    const list = [rel(723, 'other', 'Deploy 9999aaaa', 'failed'), rel(722, 'new', DEPLOY, 'succeeded', true)]
    expect(commitRelease(list, SHA, { previousVersion: 723, pushedNothing: true }).served?.version).toBe(722)
  })

  it('runs it on a retry after a rollback to an older build of the same commit', () => {
    const list = [rel(724, 'a', 'Set FOO config vars', 'succeeded', true), rel(723, 'a', 'Rollback to v721'), rel(722, 'b', DEPLOY), rel(721, 'a', DEPLOY)]
    const r = commitRelease(list, SHA, { previousVersion: 724, pushedNothing: true })
    expect([r.served?.version, r.build?.version, r.since?.version]).toEqual([724, 721, 723])
  })

  it('is taken from the read after the push alone, never from an earlier read’s current flag', () => {
    const history = [rel(722, 'new', DEPLOY, 'succeeded', true), rel(721, 'old', 'Deploy 7777aaaa')]
    expect(commitRelease([], SHA, { previousVersion: 722, pushedNothing: true, history }).problem).toBe("Heroku's releases came back empty after the push")
    const partial = [rel(723, 'other', 'Deploy 9999aaaa', 'failed')]
    expect(commitRelease(partial, SHA, { previousVersion: 722, pushedNothing: true, history: [...partial, ...history] }).problem).toBe(
      "v722, Heroku's build of 59d94cd6, succeeded but Heroku serves no release Heroku marks current",
    )
    // A read that came back with only an older release, marked or not, is refused, never taken as what is served.
    const stale = [rel(721, 'a', DEPLOY)]
    expect(commitRelease(stale, SHA, { previousVersion: 723, pushedNothing: true, history: [...history, ...stale] }).problem).toBe(
      "Heroku's releases read after the push end at v721, older than v723 read before it",
    )
  })

  it('is refused when the read after the push marks an older release current than the read before it', () => {
    // A rollback is a new release, so what Heroku serves never goes back in version: this read is out of date.
    const after = [rel(724, 'c', 'Set FOO config vars'), rel(723, 'a', 'Rollback to v721'), rel(721, 'a', DEPLOY, 'succeeded', true)]
    expect(commitRelease(after, SHA, { previousVersion: 724, pushedNothing: true, liveVersion: 723 }).problem).toBe(
      "Heroku's releases read after the push mark v721 current, older than v723 marked current before it",
    )
  })

  it('names a failed newer build of the commit before one not done', () => {
    const list = [rel(724, 'd', DEPLOY, 'pending'), rel(723, 'c', DEPLOY, 'failed'), rel(721, 'a', DEPLOY, 'succeeded', true)]
    expect(commitRelease(list, SHA, { previousVersion: 721, pushedNothing: true }).problem).toBe("v723, Heroku's build of 59d94cd6, is failed")
  })

  it('is refused when a newer build of the commit is not what Heroku serves, the failed one named first', () => {
    const list = [rel(723, 'c', DEPLOY), rel(722, 'b', DEPLOY, 'failed'), rel(721, 'a', DEPLOY, 'succeeded', true)]
    expect(commitRelease(list, SHA, { previousVersion: 721, pushedNothing: true }).problem).toBe("v722, Heroku's build of 59d94cd6, is failed")
    const unserved = [rel(722, 'b', DEPLOY), rel(721, 'a', DEPLOY, 'succeeded', true)]
    expect(commitRelease(unserved, SHA, { previousVersion: 721, pushedNothing: true }).problem).toBe(
      'v722, Heroku\'s build of 59d94cd6, succeeded but Heroku serves v721, "Deploy 59d94cd6"',
    )
  })

  it('is refused on a retry when a newer build of the commit did not succeed', () => {
    const list = [rel(722, 'b', DEPLOY, 'failed'), rel(721, 'a', DEPLOY, 'succeeded', true)]
    expect(commitRelease(list, SHA, { previousVersion: 721, pushedNothing: true }).problem).toBe("v722, Heroku's build of 59d94cd6, is failed")
    // An older failed build below what Heroku serves is no concern.
    const older = [rel(722, 'a', DEPLOY, 'succeeded', true), rel(721, 'b', DEPLOY, 'failed')]
    expect(commitRelease(older, SHA, { previousVersion: 722, pushedNothing: true }).served?.version).toBe(722)
  })

  it('is refused when the push’s build failed, naming what Heroku still serves', () => {
    const r = commitRelease([rel(723, 'new', DEPLOY, 'failed'), rel(722, 'old', 'Deploy 7777aaaa', 'succeeded', true)], SHA, { previousVersion: 722, pushedNothing: false })
    expect(r.problem).toBe("v723, Heroku's build of 59d94cd6, is failed")
    expect(r.note).toBe('its release v723 is failed, so Heroku serves v722, "Deploy 7777aaaa"')
  })

  it('is refused when it runs other code, though the commit was built before', () => {
    const list = [rel(724, 'other', 'Deploy 9999aaaa', 'succeeded', true), rel(723, 'new', DEPLOY)]
    expect(commitRelease(list, SHA, { previousVersion: 723, pushedNothing: false }).problem).toBe(
      'Heroku serves v724, "Deploy 9999aaaa", not this commit\'s code (its newest build is v723, succeeded)',
    )
  })

  it('is refused when a config var’s name holds the commit id but the code is older', () => {
    const list = [rel(724, 'old', `Set ABC${SHA.slice(0, 8)} config vars`, 'succeeded', true), rel(723, 'old', 'Deploy 7777aaaa')]
    expect(commitRelease(list, SHA, { previousVersion: 723, pushedNothing: false }).problem).toBe(
      'Heroku serves v724, "Set ABC59d94cd6 config vars", not this commit\'s code (none of the last 2 releases is a build of 59d94cd6)',
    )
  })

  it('is refused when Heroku made no release, or only one that predates the deploy', () => {
    expect(commitRelease([rel(722, 'old', 'Deploy 7777aaaa', 'succeeded', true)], SHA, { previousVersion: 722, pushedNothing: false }).problem).toBe('Heroku made no new release')
    // A config var set while the push made no release: newer than the deploy's start, but it runs the old build.
    const list = [rel(724, 'new', 'Set FOO config vars', 'succeeded', true), rel(723, 'new', DEPLOY)]
    expect(commitRelease(list, SHA, { previousVersion: 723, pushedNothing: false }).problem).toBe(
      'Heroku made no new release of 59d94cd6; the build of it Heroku serves, v723, predates this deploy',
    )
  })

  it('is refused when what it serves has no slug and does not name the commit', () => {
    const list = [rel(724, null, 'Set FOO config vars', 'succeeded', true), { ...rel(723, null, DEPLOY) }]
    expect(commitRelease(list, SHA, { previousVersion: 722, pushedNothing: false }).problem).toMatch(/^Heroku serves v724/)
  })
})
