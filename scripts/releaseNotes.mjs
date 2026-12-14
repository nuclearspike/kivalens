// A release date is a calendar day in the project's time zone. Keep it as
// YYYY-MM-DD in git and on the page, regardless of the reader's time zone.
export function releaseDay(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Denver' }).format(now)
}

export function recentReleases(releases, today = releaseDay()) {
  // Day zero of the next month gives the last day of the target month.
  // Clamp August 31 to February 28 or 29 instead of rolling into March.
  const start = new Date(today)
  const day = start.getUTCDate()
  start.setUTCMonth(start.getUTCMonth() - 5, 0)
  start.setUTCDate(Math.min(day, start.getUTCDate()))
  const cutoff = start.toISOString().slice(0, 10)
  return releases.filter(({ date }) => date >= cutoff && date <= today)
}

export const notesPath = 'src/releaseNotes.json'

// Called by the language check and the deploy script. The order here is the
// order on the page. One heading per date, one translation key per bullet.
export function releaseKeys(releases) {
  if (!Array.isArray(releases) || !releases.length) throw new Error(`No releases in ${notesPath}`)
  const keys = new Set()
  let prior
  for (const { date, items } of releases) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      throw new Error(`Invalid release date in ${notesPath}: ${date}`)
    }
    if (prior && prior <= date) throw new Error(`Group notes by date, newest first in ${notesPath}: ${date}`)
    prior = date
    if (!Array.isArray(items) || !items.length) throw new Error(`No release notes for ${date}`)
    for (const key of items) {
      if (typeof key !== 'string' || !/^news_[a-z0-9_]+$/.test(key) || keys.has(key)) {
        throw new Error(`Invalid or duplicate release note key on ${date}: ${key}`)
      }
      keys.add(key)
    }
  }
  return keys
}

// Read both commits, never a local edit. A retry of the same push creates no
// new release. A second push on the same day needs another note under that day.
export function checkReleaseUpdate(git, from, to, today = releaseDay()) {
  if (from === to) return 'No new push'
  const read = sha => JSON.parse(git('cat-file', 'blob', `${sha}:${notesPath}`))
  const next = read(to)
  releaseKeys(next)
  // The commit before the first deployment of What’s New has no notes file.
  const before = git('ls-tree', '--name-only', from, '--', notesPath) ? read(from) : []
  const published = new Set(before.flatMap(group => group.items))
  const additions = next[0].items.filter(key => !published.has(key))
  if (next[0].date !== today || !additions.length) {
    throw new Error(`Add a new note for ${today} to ${notesPath} and translate it in src/i18n/locales. See README.md.`)
  }
  for (const { date, items } of recentReleases(before, today)) {
    const retained = next.find(group => group.date === date)
    if (!items.every(key => retained?.items.includes(key))) {
      throw new Error(`Keep the published notes for ${date} in ${notesPath}.`)
    }
  }
  return `${today} — ${additions.join(', ')}`
}
