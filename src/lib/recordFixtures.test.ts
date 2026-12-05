import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

// scripts/record-upstream-fixtures.mjs --only records just the named files. A name it never
// records, or no name, is refused before anything is asked of Kiva or Google, never a quiet
// "recorded 0 files" or a full run in its place.
const script = path.join(process.cwd(), 'scripts/record-upstream-fixtures.mjs')
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20_000 })

describe('recording only some upstream answers', () => {
  it('refuses a file name it does not record', () => {
    const result = run('--only', 'kiva-supergraph-regoin-all.json')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('--only names files this script does not record: kiva-supergraph-regoin-all.json')
    expect(result.stdout).not.toContain('recorded')
  })

  it('refuses --only with no names', () => {
    const result = run('--only')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('--only needs the names of the files to record')
    expect(result.stdout).not.toContain('recorded')
  })
})
