import { afterEach, describe, expect, it } from 'vitest'
import { teamGraphDay, teamGraphMonth } from './teamGraphDates'
import { recorded } from '../test/upstream'

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

describe("a team graph's dates are on Kiva's calendar for every reader", () => {
  // The first reading of Church of the Flying Spaghetti Monster's Membership answer: 2012-04-30T16:36:50Z.
  const [first] = JSON.parse(recorded('kiva-graphdata-team-members-191.json').body ?? '').graphData as Array<[string, number]>
  const moment = Number(first[0])

  for (const readerZone of ['America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
    it(`in ${readerZone}`, () => {
      process.env.TZ = readerZone
      expect(new Date(moment).toISOString()).toBe('2012-04-30T16:36:50.000Z')
      expect(teamGraphMonth(moment, 'en')).toBe('Apr 2012')
      expect(teamGraphDay(moment, 'en')).toBe('Apr 30, 2012')
    })
  }
})
