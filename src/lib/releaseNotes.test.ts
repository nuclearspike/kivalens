import { describe, expect, it } from 'vitest'
import { checkReleaseUpdate, notesPath, recentReleases, releaseDay, releaseKeys } from '../../scripts/releaseNotes.mjs'
import releases from '../releaseNotes.json'
import en from '../i18n/locales/en'

const group = (date: string, ...items: string[]) => ({ date, items })
const day = '2026-12-13'
const first = group(day, 'news_first')
const both = group(day, 'news_second', 'news_first')

// Simulate only the two immutable Git reads. The working tree may contain a
// newer draft and must never determine whether a push has its own notes.
function check(before: typeof releases, after: typeof releases, target = 'next') {
  const git = (...args: string[]) => {
    if (args.join(' ') === `ls-tree --name-only old -- ${notesPath}`) return before.length ? notesPath : ''
    if (args.join(' ') === `cat-file blob old:${notesPath}`) return JSON.stringify(before)
    if (args.join(' ') === `cat-file blob next:${notesPath}`) return JSON.stringify(after)
    throw new Error('Unexpected Git operation')
  }
  return checkReleaseUpdate(git, 'old', target, day)
}

describe('the six months of changes on About', () => {
  it('uses the same Mountain date around midnight in winter and summer', () => {
    expect(releaseDay(new Date('2026-12-14T06:59:59Z'))).toBe(day)
    expect(releaseDay(new Date('2026-12-14T07:00:00Z'))).toBe('2026-12-14')
    expect(releaseDay(new Date('2026-06-14T06:00:00Z'))).toBe('2026-06-14')
  })

  it.each([
    ['2026-08-31', '2026-02-28', '2026-02-27'],
    ['2028-08-31', '2028-02-29', '2028-02-28'],
    ['2027-01-31', '2026-07-31', '2026-07-30'],
    ['2026-12-13', '2026-06-13', '2026-06-12'],
  ])('includes the exact cutoff for %s and no future changes', (now, cutoff, old) => {
    const input = ['2030-01-01', now, cutoff, old].map(date => group(date, 'news_example'))
    expect(recentReleases(input, now).map(row => row.date)).toEqual([now, cutoff])
  })

  it('lists unique, dated changes with real catalog entries', () => {
    const keys = releaseKeys(releases)
    for (const key of keys) expect(en[key]?.trim(), key).toBeTruthy()
  })

  it('rejects invalid days, empty notes, duplicate days or keys, and dates out of order', () => {
    for (const rows of [
      [], [group('2026-02-29', 'news_invalid')], [group(day)], [first, both],
      [first, group('2026-12-12', 'news_first')], [group('2026-12-12', 'news_previous'), first],
      [group(day, 'A sentence instead of a key')],
    ]) expect(() => releaseKeys(rows)).toThrow()
  })
})

describe('each deploy updates What’s New', () => {
  it('accepts the initial rollout, a real same-day addition and a verification retry', () => {
    expect(check([], [first])).toContain('news_first')
    expect(check([first], [both])).toContain('news_second')
    expect(check([first], [first], 'old')).toBe('No new push')
  })

  it('refuses stale, future, recycled and unchanged notes', () => {
    expect(() => check([first], [first])).toThrow(/new note/)
    expect(() => check([], [group('2026-12-12', 'news_old')])).toThrow(/new note/)
    expect(() => check([], [group('2026-12-14', 'news_future')])).toThrow(/new note/)
    expect(() => check([group('2026-12-12', 'news_first')], [first])).toThrow(/new note/)
  })

  it('protects published changes in the six-month window and permits pruning older ones', () => {
    expect(() => check([first], [group(day, 'news_second')])).toThrow(/Keep/)
    expect(() => check([group('2026-06-13', 'news_old')], [first])).toThrow(/Keep/)
    expect(check([group('2026-06-12', 'news_expired')], [first])).toContain('news_first')
  })
})
