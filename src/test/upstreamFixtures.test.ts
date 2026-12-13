import { describe, expect, it } from 'vitest'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { recorded } from './upstream'

/**
 * What the recorded answers say about Kiva and Google, as the code relies on it.
 * When a fresh recording breaks one of these, the upstream has changed: the code
 * that reads it needs looking at before the test is touched.
 */
describe('recorded upstream answers', () => {
  const names = readdirSync(path.join(process.cwd(), 'src/test/fixtures/upstream')).filter((n) => n.endsWith('.json'))

  it('say when and how they were recorded, and carry no lender id', () => {
    expect(names.length).toBeGreaterThanOrEqual(6)
    for (const name of names) {
      const r = recorded(name)
      expect(Number.isNaN(Date.parse(r.recordedAt)), name).toBe(false)
      expect(r.source, name).toMatch(/^https:\/\//)
      expect(r.how, name).toBeTruthy()
      expect(r.source, name).not.toMatch(/subject_id=(?!<lender>)/)
    }
  })

  it('Kiva sends the JSON of its graph calls labelled text/html', () => {
    for (const name of [
      'kiva-supergraph-partner-all.json',
      'kiva-supergraph-country-active-empty.json',
      'kiva-supergraph-sector-all.json',
      'kiva-supergraph-country-all.json',
      'kiva-supergraph-activity-all.json',
      'kiva-supergraph-region-all.json',
      'kiva-supergraph-gender-all.json',
      'kiva-graphdata-team.json',
    ]) {
      const r = recorded(name)
      expect(r.status, name).toBe(200)
      expect(r.headers?.['content-type'], name).toMatch(/^text\/html/)
      expect(() => JSON.parse(r.body ?? ''), name).not.toThrow()
    }
  })

  it('Kiva names a portfolio’s genders female, male and unspecified, and its loans without a field partner as partner -1 with no name', () => {
    expect(JSON.parse(recorded('kiva-supergraph-gender-all.json').body!).lookup).toEqual({ unspecified: 'Unspecified', male: 'Male', female: 'Female' })
    expect(JSON.parse(recorded('kiva-supergraph-partner-all.json').body!).lookup['-1']).toBeNull()
  })

  it('Kiva answers a slice the lender has no loans in with an error object, as JSON', () => {
    expect(JSON.parse(recorded('kiva-supergraph-country-active-empty.json').body!)).toEqual({ error: 'Could not retrieve stats.' })
  })

  it('Kiva’s listing has no terms, story or borrowers; its detail for the same loans has all three', () => {
    const listed = recorded('kiva-search-page.json').loans!
    const details = recorded('kiva-loan-details.json').loans!
    expect(details.map((d) => d.id).sort()).toEqual(listed.map((l) => l.id).sort())
    for (const l of listed) {
      expect(l).not.toHaveProperty('terms')
      expect(l).not.toHaveProperty('borrowers')
      expect((l.description as { texts?: unknown }).texts).toBeUndefined()
    }
    for (const d of details) {
      expect(d.terms).toEqual(expect.objectContaining({ scheduled_payments: expect.any(Array) }))
      expect(Array.isArray(d.borrowers)).toBe(true)
      expect((d.description as { texts: { en: string } }).texts.en.length).toBeGreaterThan(0)
    }
  })

  it('Kiva’s loan detail still holds the story of a loan that has closed, with its status and funding', () => {
    const closed = recorded('kiva-loan-details-closed.json')
    const later = closed.loans!
    const [funded, expired] = later
    // The first is kept beside Kiva's earlier answer for it, from while it raised money.
    expect(closed.earlier).toEqual([expect.objectContaining({ id: funded.id, status: 'fundraising' })])
    expect(funded).toMatchObject({ status: 'funded', funded_amount: funded.loan_amount })
    expect(Number.isNaN(Date.parse(String(funded.funded_date)))).toBe(false)
    expect(expired.status).toBe('expired')
    expect(Number(expired.funded_amount)).toBeLessThan(Number(expired.loan_amount))
    for (const d of later) expect((d.description as { texts: { en: string } }).texts.en.length).toBeGreaterThan(0)
  })

  it('Kiva answers the lookup of a loan id it does not have with 404 and an error object, as JSON', () => {
    const r = recorded('kiva-loan-unknown-id.json')
    expect(r.status).toBe(404)
    expect(r.headers?.['content-type']).toMatch(/^application\/json/)
    expect(JSON.parse(r.body!)).toEqual({ code: 'org.kiva.InvalidIdentifier', message: 'Invalid loan ID' })
  })

  it('Google sends the research sheet as CSV after a redirect to its content host', () => {
    const r = recorded('google-sheet-export.json')
    expect(r.redirect?.status).toBeGreaterThanOrEqual(301)
    expect(new URL(r.redirect!.location).hostname).toMatch(/^doc-[a-z0-9-]+-sheets\.googleusercontent\.com$/)
    expect(r.headers?.['content-type']).toMatch(/^text\/csv/)
    expect(r.body).toMatch(/^ID,/)
  })
})
