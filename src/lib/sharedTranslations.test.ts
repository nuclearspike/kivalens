import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { memoryTranslations, memoryUsage, type RuntimeTranslations } from '../../server/runtime.mjs'
import { recorded } from '../test/upstream'

/**
 * A loan's story is translated once into each language for every reader, and kept
 * only while the loan raises money (server/translations.mjs).
 *
 * Each "server" here is a fresh copy of the server's modules (vi.resetModules), so
 * it shares nothing with another but the translation store it is given: what a
 * second dyno, or the same dyno after a restart, has. OpenAI is a stand-in at the
 * fetch the server calls; Kiva answers with recorded loans.
 */

type Answer = { content?: string; finish_reason?: string; status?: number; stalledBody?: boolean }
type CompletionBody = { model: string; messages: Array<{ role: string; content: string }> }
type Loan = { id: number; description: { texts: { en: string } }; [k: string]: unknown }

/** The stand-in model: by default it "translates" by tagging the text with the language it was asked for. */
const provider = vi.fn<(body: CompletionBody) => Promise<Answer> | Answer>()
const asked = (body: CompletionBody) => ({
  lang: /into (.+?)\./.exec(body.messages[0].content)?.[1] ?? '?',
  source: body.messages[1].content,
})
const echo = (body: CompletionBody): Answer => {
  const { lang, source } = asked(body)
  return { content: `[${lang}] ${source}` }
}

/** Kiva's recorded answer for these loans' details, as it served them while they raised money. */
const recordedLoans = () => recorded('kiva-loan-details.json').loans! as unknown as Loan[]
const [FIRST, SECOND, THIRD] = recordedLoans().map((l) => l.id)
/** Stories Kiva now tells differently from the recording (an edit by the borrower's partner). */
let edits: Record<number, string> = {}
/** Statuses Kiva now reports for loans that have closed since the recording. */
let closures: Record<number, string> = {}
const asKivaNow = (l: Loan) => ({
  ...l,
  ...(edits[l.id] ? { description: { ...l.description, texts: { en: edits[l.id] } } } : {}),
  ...(closures[l.id] ? { status: closures[l.id], funded_amount: l.loan_amount, funded_date: new Date().toISOString() } : {}),
})
/** Kiva's per-loan answers: the recorded loans, as Kiva tells them now. */
const kivaNow = (url: string) => {
  const wanted = url.split('/loans/')[1].split('.json')[0].split(',').map(Number)
  return Response.json({ loans: recordedLoans().filter((l) => wanted.includes(l.id)).map(asKivaNow) })
}
let kiva: (url: string) => Response = kivaNow
/** Everything else the server asks of Kiva and Google (a refresh); nothing by default. */
let elsewhere: ((url: string) => Response) | null = null

beforeAll(() => {
  vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-used')
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/chat/completions')) {
      const body = JSON.parse(String(init?.body)) as CompletionBody
      // A call the client gives up on (its timeout) ends as a real fetch would.
      const abandoned = new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
      const answer = await Promise.race([provider(body), abandoned])
      // An error status whose body never finishes arriving.
      if (answer.stalledBody) return new Response(new ReadableStream({ start() {} }), { status: answer.status ?? 503, headers: { 'Content-Type': 'application/json' } })
      if (answer.status && answer.status !== 200)
        return Response.json({ error: { message: 'refused by the stand-in', type: 'server_error' } }, { status: answer.status })
      return Response.json({
        id: 'chatcmpl-test', object: 'chat.completion', created: 0, model: body.model,
        choices: [{ index: 0, finish_reason: answer.finish_reason ?? 'stop', message: { role: 'assistant', content: answer.content ?? '' } }],
        usage: { prompt_tokens: 100, completion_tokens: 120, total_tokens: 220 },
      })
    }
    if (/api\.kivaws\.org\/v1\/loans\/[\d,]+\.json/.test(url)) return kiva(url)
    if (elsewhere) return elsewhere(url)
    throw new Error(`unexpected fetch in a translation test: ${url}`)
  })
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
afterEach(() => {
  provider.mockReset()
  provider.mockImplementation(echo)
  kiva = kivaNow
  edits = {}
  closures = {}
  elsewhere = null
})
provider.mockImplementation(echo)

/** The store, recording each claim's outcome: a token when won, null when another process holds it. */
function watchClaims(store: RuntimeTranslations) {
  const outcomes: Array<string | null> = []
  const watched: RuntimeTranslations = { ...store, claim: async (slot, ms) => {
    const token = await store.claim(slot, ms)
    if (!slot.startsWith('failed:')) outcomes.push(token)
    return token
  } }
  return { store: watched, outcomes }
}

/** A fresh server process holding Kiva's recorded loans as its published batch, sharing `store`. */
async function startServer(store: RuntimeTranslations, parts: Record<string, unknown> = {}) {
  vi.resetModules()
  const runtime = await import('../../server/runtime.mjs')
  const core = await import('../../server/klCore.mjs')
  const ai = await import('../../server/aiChat.mjs')
  const translations = await import('../../server/translations.mjs')
  runtime.configureRuntime({ translations: store, ...parts })
  const state = core.createState()
  state.allLoans = recordedLoans().map((raw) => core.processLoan(raw).loan)
  state.fundraisingIds = new Set(state.allLoans.map((l) => (l as Loan).id))
  state.fundraisingAt = Date.now()
  const ask = async (loanId: unknown, lang: string, client = '203.0.113.5', extra: Record<string, unknown> = {}) => {
    const response = await ai.handleChat(state, new Request('http://localhost/api/translate', {
      method: 'POST',
      headers: { 'x-forwarded-for': client },
      body: JSON.stringify({ loanId, lang, ...extra }),
    }))
    return { status: response!.status, retryAfter: response!.headers.get('Retry-After'), body: (await response!.json()) as Record<string, unknown> }
  }
  const held = (id: number) => (state.allLoans as Loan[]).find((l) => l.id === id)!
  return { state, core, translations, runtime, ask, held }
}

const storyOf = (id: number) => edits[id] ?? recordedLoans().find((l) => l.id === id)!.description.texts.en

/** A promise the test settles, for a provider call held open. */
function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release }
}
const quietly = async <T,>(work: (logged: ReturnType<typeof vi.spyOn>) => Promise<T>) => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    return await work(logged)
  } finally {
    logged.mockRestore()
  }
}
const failureLines = (logged: ReturnType<typeof vi.spyOn>) => logged.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[translate] failed:'))

describe("a loan's story, translated once for every reader", () => {
  it('a second reader, on another server or after a restart, gets the kept translation with no new translation call', async () => {
    const store = memoryTranslations()
    const first = await startServer(store)
    const made = await first.ask(FIRST, 'de')
    expect(made.status).toBe(200)
    expect(made.body).toEqual({ translation: `[German] ${storyOf(FIRST)}`, cached: false })
    expect(provider).toHaveBeenCalledTimes(1)

    expect((await first.ask(FIRST, 'de')).body).toEqual({ translation: made.body.translation, cached: true })
    const second = await startServer(store) // nothing in common with the first but the store
    expect((await second.ask(FIRST, 'de')).body).toEqual({ translation: made.body.translation, cached: true })
    expect(provider).toHaveBeenCalledTimes(1)

    // Another language is its own translation.
    expect((await second.ask(FIRST, 'ja')).body).toEqual({ translation: `[Japanese] ${storyOf(FIRST)}`, cached: false })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('readers asking at the same moment share one translation call, on one server and across servers', async () => {
    const { store, outcomes } = watchClaims(memoryTranslations())
    const one = await startServer(store)
    const other = await startServer(store)
    const held = gate()
    provider.mockImplementation(async (body) => {
      await held.promise
      return echo(body)
    })
    const asks = [one.ask(FIRST, 'fr'), one.ask(FIRST, 'fr', '198.51.100.7'), other.ask(FIRST, 'fr'), other.ask(FIRST, 'fr')]
    // Released only once the other server has tried for the translation and found it taken.
    await vi.waitFor(() => expect(outcomes).toContain(null))
    expect(provider).toHaveBeenCalledTimes(1)
    held.release()
    const answers = await Promise.all(asks)
    const translation = `[French] ${storyOf(FIRST)}`
    expect(answers.map((a) => [a.status, a.body.translation])).toEqual(Array(4).fill([200, translation]))
    expect(answers.filter((a) => a.body.cached === false)).toHaveLength(1)
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('an edited story is translated again, and the translation of the old story is never served for it', async () => {
    const server = await startServer(memoryTranslations())
    const before = await server.ask(FIRST, 'es')
    expect(before.body.translation).toBe(`[Spanish] ${storyOf(FIRST)}`)
    // Kiva has the edited story, and so does the next batch.
    edits[FIRST] = `${storyOf(FIRST)} (Updated: she also bought a second sewing machine.)`
    server.held(FIRST).description = { texts: { en: edits[FIRST] } }

    const after = await server.ask(FIRST, 'es')
    expect(after.body).toEqual({ translation: `[Spanish] ${edits[FIRST]}`, cached: false })
    expect(provider).toHaveBeenCalledTimes(2)
    expect((await server.ask(FIRST, 'es')).body).toEqual({ translation: after.body.translation, cached: true })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('the story translated is the one Kiva tells now, not an older copy in the batch', async () => {
    const server = await startServer(memoryTranslations())
    edits[SECOND] = `${storyOf(SECOND)}\n\nShe has since hired a helper.`
    const answer = await server.ask(SECOND, 'pt-BR')
    expect(answer.body.translation).toBe(`[Brazilian Portuguese] ${edits[SECOND]}`)
    expect(provider.mock.calls.map(([b]) => asked(b).source)).toEqual([edits[SECOND]])
  })

  it.each<[string, Answer, string]>([
    ['refused by the model', { status: 400 }, ''],
    ['cut off at its length limit', { content: '[German] Halb übersetzt', finish_reason: 'length' }, 'stopped before the end (length)'],
    ['stopped by the content filter', { content: '[German] Halb', finish_reason: 'content_filter' }, 'stopped before the end (content_filter)'],
    ['empty', { content: '   ' }, 'no text'],
    ['missing paragraphs, though the model said it was done', { content: 'Julius wohnt in der Provinz Cebu.' }, "of the story's 3 lines"],
  ])('a translation that was %s is not kept, is logged, and the next request tries again', async (_what, failure, reason) => {
    const store = memoryTranslations()
    const server = await startServer(store)
    await quietly(async (logged) => {
      provider.mockImplementationOnce(() => failure)
      const failed = await server.ask(SECOND, 'de')
      expect(failed).toMatchObject({ status: 502, body: { error: 'translate_failed' } })
      expect(await store.get(SECOND, 'de')).toBeNull()
      expect(failureLines(logged)).toHaveLength(1)
      expect(failureLines(logged)[0]).toContain(reason)
      // The server's line names the step and the reason, never the loan.
      expect(logged.mock.calls.flat().join(' ')).not.toContain(String(SECOND))

      const retried = await server.ask(SECOND, 'de')
      expect(retried).toMatchObject({ status: 200, body: { translation: `[German] ${storyOf(SECOND)}`, cached: false } })
      expect((await server.ask(SECOND, 'de')).body.cached).toBe(true)
      expect(provider).toHaveBeenCalledTimes(2)
    })
  })

  it('a failed call is made once, not retried behind the lender (who would see Heroku give up at 30 s)', async () => {
    const server = await startServer(memoryTranslations())
    await quietly(async () => {
      provider.mockImplementationOnce(() => ({ status: 500 }))
      expect((await server.ask(THIRD, 'nl')).status).toBe(502)
      expect(provider).toHaveBeenCalledTimes(1)
    })
  })

  it('a whole translation that writes its paragraphs with single line breaks is kept', async () => {
    const server = await startServer(memoryTranslations())
    provider.mockImplementationOnce((body) => ({ content: `[German] ${asked(body).source.replace(/\n\s*\n/g, '\n')}` }))
    expect(await server.ask(SECOND, 'de')).toMatchObject({ status: 200, body: { cached: false } })
  })

  it('an answer of only the first sentence of each paragraph is not kept, where that is well short of the story', async () => {
    const server = await startServer(memoryTranslations())
    await quietly(async (logged) => {
      provider.mockImplementationOnce((body) => ({
        content: asked(body).source.split(/\n\s*\n/).map((p) => p.split(/(?<=[.!?])\s/)[0]).join('\n\n'),
      }))
      expect(await server.ask(FIRST, 'fr')).toMatchObject({ status: 502 })
      expect(failureLines(logged)[0]).toContain("of the story's length")
    })
  })

  it('a request answers within its deadline, under Heroku\'s 30 s, however long the model takes', async () => {
    vi.stubEnv('TRANSLATE_DEADLINE_MS', '8000') // the model gets what is left after 3.5 s for storing
    try {
      const server = await startServer(memoryTranslations())
      provider.mockImplementation(() => new Promise(() => {})) // never answers
      await quietly(async () => {
        const started = Date.now()
        expect(await server.ask(THIRD, 'es')).toMatchObject({ status: 502 })
        expect(Date.now() - started).toBeLessThan(8000)
        expect(provider).toHaveBeenCalledTimes(1)
      })
    } finally {
      vi.stubEnv('TRANSLATE_DEADLINE_MS', undefined as unknown as string)
    }
  })

  it('a budget that cannot be read in time is not a reason to wait past the deadline, or to pay', async () => {
    const usage = { ...memoryUsage(), getSpend: () => new Promise<number>(() => {}) }
    const server = await startServer(memoryTranslations(), { usage })
    await quietly(async () => {
      const started = Date.now()
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 503, body: { error: 'unavailable' } })
      expect(Date.now() - started).toBeLessThan(3000)
    })
    expect(provider).not.toHaveBeenCalled()
  })

  it('a budget or allowance that cannot be read stops the call rather than waving it through', async () => {
    const unreadable = { ...memoryUsage(), getSpend: async () => { throw new Error('Redis read failed') } }
    const server = await startServer(memoryTranslations(), { usage: unreadable })
    await quietly(async () => {
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 503, body: { error: 'unavailable' } })
    })
    const store = memoryTranslations()
    const counting: RuntimeTranslations = { ...store, count: async (bucket, ms) => {
      if (bucket.startsWith('new:')) throw new Error('Redis count failed')
      return store.count(bucket, ms)
    } }
    const other = await startServer(counting)
    await quietly(async () => {
      expect(await other.ask(FIRST, 'de')).toMatchObject({ status: 503, body: { error: 'unavailable' } })
    })
    expect(provider).not.toHaveBeenCalled()
  })

  it('a loan already known closed uses none of the reader\'s allowance', async () => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', '1')
    try {
      const store = memoryTranslations()
      const server = await startServer(store)
      await store.forget([FIRST], { closedForMs: 60_000 })
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 409 })
      expect((await server.ask(SECOND, 'de')).status).toBe(200)
      expect(provider).toHaveBeenCalledTimes(1)
    } finally {
      vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', undefined as unknown as string)
    }
  })

  it('a closure recorded while the call was being admitted still stops it', async () => {
    const store = memoryTranslations()
    const budget = gate()
    const usage = { ...memoryUsage(), getSpend: vi.fn(async () => { await budget.promise; return 0 }) }
    const server = await startServer(store, { usage })
    const asking = server.ask(FIRST, 'de')
    await vi.waitFor(() => expect(usage.getSpend).toHaveBeenCalled())
    await store.forget([FIRST], { closedForMs: 60_000 }) // a lookup elsewhere hears Kiva report it funded
    budget.release()
    expect(await asking).toMatchObject({ status: 409, body: { error: 'not_fundraising' } })
    expect(provider).not.toHaveBeenCalled()
  })

  it('a model whose error answer stalls mid-body is given up on within the deadline', async () => {
    vi.stubEnv('TRANSLATE_DEADLINE_MS', '8000')
    try {
      const server = await startServer(memoryTranslations())
      provider.mockImplementation(() => ({ status: 503, stalledBody: true }))
      await quietly(async () => {
        const started = Date.now()
        expect(await server.ask(THIRD, 'de')).toMatchObject({ status: 502 })
        expect(Date.now() - started).toBeLessThan(8000)
      })
    } finally {
      vi.stubEnv('TRANSLATE_DEADLINE_MS', undefined as unknown as string)
    }
  })

  it('readers waiting on a translation that fails all hear it failed, nothing is kept, and only one call is made', async () => {
    const { store, outcomes } = watchClaims(memoryTranslations())
    const one = await startServer(store)
    const other = await startServer(store)
    const held = gate()
    provider.mockImplementation(async () => {
      await held.promise
      return { content: 'partial', finish_reason: 'length' }
    })
    await quietly(async () => {
      const asks = [one.ask(FIRST, 'it'), one.ask(FIRST, 'it'), other.ask(FIRST, 'it')]
      await vi.waitFor(() => expect(outcomes).toContain(null))
      held.release()
      expect((await Promise.all(asks)).map((a) => a.status)).toEqual([502, 502, 502])
      expect(provider).toHaveBeenCalledTimes(1)
      expect(await store.get(FIRST, 'it')).toBeNull()
    })
  })
})

describe('a loan that stops raising money loses its translations, every language', () => {
  async function translatedTwice(store: RuntimeTranslations = memoryTranslations()) {
    const server = await startServer(store)
    for (const [id, lang] of [[FIRST, 'de'], [FIRST, 'fr'], [FIRST, 'zh-Hans'], [SECOND, 'de']] as const)
      expect((await server.ask(id, lang)).status).toBe(200)
    expect((await store.loanIds()).sort()).toEqual([FIRST, SECOND].sort())
    return { store, server }
  }

  /** A refresh's view of Kiva: the recorded listing, reduced to `listed`, and details for `detailed`. */
  function refreshFrom(listed: () => number[], detailed: () => number[]) {
    const listing = recorded('kiva-search-page.json').loans!
    kiva = (url) => {
      const wanted = url.split('/loans/')[1].split('.json')[0].split(',').map(Number)
      // A batch of details (the refresh's) answers for `detailed`; one loan's (a lookup's) always.
      const answering = wanted.length > 1 ? wanted.filter((id) => detailed().includes(id)) : wanted
      return Response.json({ loans: recordedLoans().filter((l) => answering.includes(l.id)).map(asKivaNow) })
    }
    elsewhere = (url) => {
      if (url.includes('/loans/search.json')) return Response.json({ paging: { page: 1, pages: 1 }, loans: listing.filter((l) => listed().includes(l.id)) })
      // Not what these tests are about: no partners, no A+ sheet, no taxonomy.
      if (url.includes('/partners.json')) return Response.json({ paging: { page: 1, pages: 1 }, partners: [] })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      if (url.includes('graphql')) return Response.json({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      throw new Error(`unexpected fetch: ${url}`)
    }
  }
  const publish = async (server: Awaited<ReturnType<typeof startServer>>) => {
    // A refresh reads the listing after what came before it, not in the same millisecond.
    await new Promise((r) => setTimeout(r, 5))
    await server.core.prepareData(server.state, () => {})
    clearTimeout(server.state.snapshotTimer!)
  }

  it('when the next published batch no longer lists it, while one Kiva lists but sent no details for keeps its own', async () => {
    const store = memoryTranslations()
    const server = await startServer(store)
    let listed = [FIRST, SECOND]
    let detailed = [FIRST, SECOND, THIRD]
    refreshFrom(() => listed, () => detailed)
    await publish(server)
    // THIRD is new since that batch: the route asks Kiva, which confirms it.
    for (const [id, lang] of [[FIRST, 'de'], [FIRST, 'fr'], [SECOND, 'de'], [THIRD, 'ja']] as const)
      expect((await server.ask(id, lang)).status).toBe(200)

    // FIRST has funded and left the listing; THIRD is listed, but its details do not arrive.
    closures[FIRST] = 'funded'
    listed = [SECOND, THIRD]
    detailed = [SECOND]
    await publish(server)
    await vi.waitFor(async () => expect((await store.loanIds()).sort()).toEqual([SECOND, THIRD].sort()))
    expect(await store.get(FIRST, 'de')).toBeNull()
    expect(await store.get(FIRST, 'fr')).toBeNull()
    expect(await store.get(SECOND, 'de')).not.toBeNull()
    expect(await store.get(THIRD, 'ja')).not.toBeNull()
  })

  it('but not a loan translated after the batch began reading the listing, which the next batch judges', async () => {
    const { store, server } = await translatedTwice()
    const listedAt = Date.now() + 1 // both translations were written before this
    await new Promise((r) => setTimeout(r, 5))
    const posted = 3300001 // a loan posted after the listing passed it: Kiva confirms it is raising money
    kiva = (url) => (url.includes(`/${posted}.json`) ? Response.json({ loans: [{ ...recordedLoans()[0], id: posted }] }) : new Response('', { status: 503 }))
    expect((await server.ask(posted, 'de')).status).toBe(200)
    await server.translations.sweepTranslations(new Set([SECOND]), () => {}, listedAt)
    expect((await store.loanIds()).sort()).toEqual([SECOND, posted].sort())
    // The next batch, listed after it was written and still without it, does judge it.
    await server.translations.sweepTranslations(new Set([SECOND]), () => {}, Date.now() + 1)
    expect(await store.loanIds()).toEqual([SECOND])
  })

  it('as soon as a lookup hears from Kiva that it closed', async () => {
    const { store, server } = await translatedTwice()
    closures[FIRST] = 'funded'
    const response = await server.core.handleApi(server.state, new Request('http://localhost/graphql', {
      method: 'POST',
      body: `{loans(ids:[${FIRST}],refresh:true){id status}}`,
    }))
    expect(((await response!.json()) as { data: { loans: Array<{ status: string }> } }).data.loans[0].status).toBe('funded')
    await vi.waitFor(async () => expect(await store.loanIds()).toEqual([SECOND]))
    expect(await store.get(FIRST, 'fr')).toBeNull()
  })

  it.each(['funded', 'expired', 'refunded'])('and a reader asking for a loan Kiva reports %s is told so, with no translation made', async (status) => {
    const { store, server } = await translatedTwice()
    // The server's batch no longer holds it, so the server asks Kiva.
    server.state.allLoans = server.state.allLoans.filter((l) => (l as Loan).id !== FIRST)
    closures[FIRST] = status
    const calls = provider.mock.calls.length
    expect(await server.ask(FIRST, 'ja')).toMatchObject({ status: 409, body: { error: 'not_fundraising' } })
    expect(provider).toHaveBeenCalledTimes(calls)
    expect(await store.get(FIRST, 'de')).toBeNull()
    expect(await store.get(FIRST, 'zh-Hans')).toBeNull()
    expect(await store.get(SECOND, 'de')).not.toBeNull()
  })

  it('and a batch that still holds it as raising money is checked with Kiva before anything is paid for', async () => {
    const { store, server } = await translatedTwice()
    closures[FIRST] = 'expired' // since the batch was published
    const calls = provider.mock.calls.length
    expect(await server.ask(FIRST, 'ja')).toMatchObject({ status: 409, body: { error: 'not_fundraising', status: 'expired' } })
    expect(provider).toHaveBeenCalledTimes(calls)
    expect(await store.loanIds()).toEqual([SECOND])
  })

  it('and a translation still being made when Kiva reports it closed is not kept', async () => {
    const store = memoryTranslations()
    const server = await startServer(store)
    const held = gate()
    provider.mockImplementation(async (body) => {
      await held.promise
      return echo(body)
    })
    const asking = server.ask(FIRST, 'de')
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1))
    closures[FIRST] = 'funded'
    await server.core.handleApi(server.state, new Request('http://localhost/graphql', { method: 'POST', body: `{loans(ids:[${FIRST}],refresh:true){id status}}` }))
    await new Promise((r) => setTimeout(r, 10))
    held.release()
    // The reader asked while it was raising money, and gets what was made.
    expect((await asking).status).toBe(200)
    expect(await store.get(FIRST, 'de')).toBeNull()
    expect(await store.loanIds()).toEqual([])
  })

  it('and a loan a lookup saw close is not translated when Kiva then cannot be asked, though the batch still holds it', async () => {
    const server = await startServer(memoryTranslations())
    closures[FIRST] = 'expired'
    await server.core.handleApi(server.state, new Request('http://localhost/graphql', { method: 'POST', body: `{loans(ids:[${FIRST}],refresh:true){id status}}` }))
    kiva = () => new Response('', { status: 503 })
    await quietly(async () => {
      expect(await server.ask(FIRST, 'ja')).toMatchObject({ status: 503, body: { error: 'status_unknown' } })
      expect(provider).not.toHaveBeenCalled()
    })
  })

  it('and an older copy of the story in the batch is never translated over a newer one when Kiva cannot be asked', async () => {
    const store = memoryTranslations()
    const server = await startServer(store)
    edits[FIRST] = `${storyOf(FIRST)} (Updated by the field partner.)`
    expect((await server.ask(FIRST, 'de')).body.translation).toBe(`[German] ${edits[FIRST]}`)
    kiva = () => new Response('', { status: 503 }) // the batch still carries the older story
    await quietly(async () => {
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 503 })
    })
    expect((await store.get(FIRST, 'de'))?.text).toBe(`[German] ${edits[FIRST]}`)
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('and a server waiting for a translation that was not kept, the loan having closed, fails rather than paying for it again', async () => {
    const { store, outcomes } = watchClaims(memoryTranslations())
    const one = await startServer(store)
    const two = await startServer(store)
    const held = gate()
    provider.mockImplementation(async (body) => {
      await held.promise
      return echo(body)
    })
    await quietly(async () => {
      const first = one.ask(FIRST, 'de')
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1))
      const second = two.ask(FIRST, 'de')
      await vi.waitFor(() => expect(outcomes).toContain(null))
      closures[FIRST] = 'funded'
      await one.core.handleApi(one.state, new Request('http://localhost/graphql', { method: 'POST', body: `{loans(ids:[${FIRST}],refresh:true){id status}}` }))
      await new Promise((r) => setTimeout(r, 10))
      held.release()
      expect((await first).status).toBe(200)
      expect((await second).status).toBe(502)
      expect(provider).toHaveBeenCalledTimes(1)
      expect(await store.loanIds()).toEqual([])
    })
  })

  it('and a publish sweep leaves a language written after its listing began', async () => {
    const { store, server } = await translatedTwice()
    const listedAt = Date.now() + 1
    await new Promise((r) => setTimeout(r, 5))
    expect((await server.ask(FIRST, 'it')).status).toBe(200)
    await server.translations.sweepTranslations(new Set([SECOND]), () => {}, listedAt)
    expect(await store.get(FIRST, 'de')).toBeNull()
    expect(await store.get(FIRST, 'zh-Hans')).toBeNull()
    expect((await store.get(FIRST, 'it'))?.text).toBe(`[Italian] ${storyOf(FIRST)}`)
  })

  it('and one Kiva reported closed after confirming it, but before the call, gets no call', async () => {
    const store = memoryTranslations()
    const server = await startServer(store)
    // Kiva confirms it (a lookup elsewhere just saw it close; this answer was older).
    await store.forget([FIRST], { closedForMs: 60_000 })
    expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 409, body: { error: 'not_fundraising' } })
    expect(provider).not.toHaveBeenCalled()
  })

  it('on the timer the refresh starts, asking Kiva itself when no batch has been published lately', async () => {
    const { store, server } = await translatedTwice()
    server.state.fundraisingAt = Date.now() - 60 * 60_000 // refreshes have been failing for an hour
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const refresh = server.core.startRefresh(server.state, () => {})
    try {
      closures[FIRST] = 'expired' // Kiva's answer; every refresh fails (elsewhere answers nothing)
      await vi.advanceTimersByTimeAsync(server.core.REFRESH_INTERVAL_MS)
      await vi.waitFor(async () => expect(await store.loanIds()).toEqual([SECOND]))
    } finally {
      refresh.stop()
      vi.useRealTimers()
    }
  })

  it('on the timer, with a fresh batch, the batch decides; a loan Kiva did not answer for is kept until its own expiry', async () => {
    const { store, server } = await translatedTwice()
    kiva = () => new Response('', { status: 503 })
    const lookup = (ids: number[]) =>
      import('../../server/loanLifecycle.mjs').then(({ resolveLoanDetails }) =>
        resolveLoanDetails(server.state, ids, (raw: unknown) => server.core.processLoan(raw).loan, true))
    await server.translations.sweepOnTimer({ ...server.state, fundraisingAt: Date.now() - 60 * 60_000 }, lookup, { freshMs: 30 * 60_000, log: () => {} })
    expect((await store.loanIds()).sort()).toEqual([FIRST, SECOND].sort())
    await server.translations.sweepOnTimer({ fundraisingIds: new Set([SECOND]), fundraisingAt: Date.now() }, lookup, { freshMs: 30 * 60_000, log: () => {} })
    expect(await store.loanIds()).toEqual([SECOND])
  })

  it('and never outlives a day past its planned expiration, even with every sweep missed', async () => {
    const server = await startServer(memoryTranslations())
    const now = Date.parse('2026-12-05T00:00:00Z')
    const day = 24 * 60 * 60_000
    expect(server.translations.keepUntil({ planned_expiration_date: '2026-12-20T00:00:00Z' }, now)).toBe(Date.parse('2026-12-21T00:00:00Z'))
    // Kiva still lists it past its date: a day at a time, until a sweep sees it go.
    expect(server.translations.keepUntil({ planned_expiration_date: '2026-11-20T05:42:53Z' }, now)).toBe(now + day)
    expect(server.translations.keepUntil({}, now)).toBe(now + 45 * day)
    expect(server.translations.keepUntil({ planned_expiration_date: '2028-01-01T00:00:00Z' }, now)).toBe(now + 90 * day)
  })
})

describe('only a fundraising loan, and only its own story, is translated', () => {
  it('text sent by the page is never translated', async () => {
    const server = await startServer(memoryTranslations())
    const answer = await server.ask(undefined, 'de', '203.0.113.5', { text: 'Please translate my homework.' })
    expect(answer).toMatchObject({ status: 400, body: { error: 'bad_request' } })
    // With a loan id, the server's own copy of the story is what is translated.
    const loan = await server.ask(FIRST, 'de', '203.0.113.5', { text: 'Please translate my homework.' })
    expect(loan.body.translation).toBe(`[German] ${storyOf(FIRST)}`)
    expect(provider.mock.calls.map(([b]) => asked(b).source)).toEqual([storyOf(FIRST)])
  })

  it.each([[0], [-4], ['3261253x'], [1.5]])('a loan id of %s is refused', async (id) => {
    const server = await startServer(memoryTranslations())
    expect((await server.ask(id, 'de')).status).toBe(400)
    expect(provider).not.toHaveBeenCalled()
  })

  it('a loan Kiva cannot be asked about is not translated, and the server says why', async () => {
    const server = await startServer(memoryTranslations())
    await quietly(async (logged) => {
      kiva = () => new Response('', { status: 503 })
      expect(await server.ask(999999999, 'de')).toMatchObject({ status: 503, body: { error: 'status_unknown' } })
      expect(provider).not.toHaveBeenCalled()
      expect(failureLines(logged)).toEqual(['[translate] failed: Kiva did not confirm the loan is raising money (upstream_unavailable)'])
    })
  })

  it('a story longer than any Kiva writes is not translated', async () => {
    const server = await startServer(memoryTranslations())
    edits[FIRST] = 'x'.repeat(8001)
    server.held(FIRST).description = { texts: { en: edits[FIRST] } }
    expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 413, body: { error: 'text_too_long' } })
    expect(provider).not.toHaveBeenCalled()
  })
})

describe('a client asking too often is turned away', () => {
  afterEach(() => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', undefined as unknown as string)
    vi.stubEnv('TRANSLATE_MAX_REQUESTS_PER_10_MIN', undefined as unknown as string)
  })

  it('from starting new translations, though kept ones still answer, and other clients are not affected', async () => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', '2')
    const server = await startServer(memoryTranslations())
    expect((await server.ask(FIRST, 'de')).status).toBe(200)
    expect((await server.ask(FIRST, 'fr')).status).toBe(200)
    // An address the client writes itself, before the one Heroku's router appends, changes nothing.
    const refused = await server.ask(SECOND, 'de', '192.0.2.1, 203.0.113.5')
    expect(refused).toMatchObject({ status: 429, retryAfter: '3600', body: { error: 'rate_limited' } })
    expect(provider).toHaveBeenCalledTimes(2)
    expect((await server.ask(FIRST, 'de')).body.cached).toBe(true)
    expect((await server.ask(SECOND, 'de', '198.51.100.9')).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(3)
  })

  it('from asking at all, past the request limit', async () => {
    vi.stubEnv('TRANSLATE_MAX_REQUESTS_PER_10_MIN', '3')
    const server = await startServer(memoryTranslations())
    for (let i = 0; i < 3; i++) expect((await server.ask(FIRST, 'de')).status).toBe(200)
    expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 429, retryAfter: '600', body: { error: 'rate_limited' } })
    expect((await server.ask(FIRST, 'de', '198.51.100.9')).status).toBe(200)
  })

  it('but waiting for a translation already being made is not counted as making one', async () => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', '1')
    const server = await startServer(memoryTranslations())
    const held = gate()
    provider.mockImplementation(async (body) => {
      await held.promise
      return echo(body)
    })
    const first = server.ask(FIRST, 'de')
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1))
    const secondTab = server.ask(FIRST, 'de') // the same reader, in another tab
    await new Promise((r) => setTimeout(r, 20))
    held.release()
    expect((await Promise.all([first, secondTab])).map((a) => a.status)).toEqual([200, 200])
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('only the request about to make a call is checked, so two readers with one call left between them make one', async () => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', '1')
    const server = await startServer(memoryTranslations())
    const answers = await Promise.all([server.ask(FIRST, 'de'), server.ask(SECOND, 'de')]) // the same reader, two loans
    expect(answers.map((a) => a.status).sort()).toEqual([200, 429])
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('a reader waiting on a request that was refused is told to try again, and then gets it, paying once', async () => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', '1')
    const budget = gate()
    const usage = { ...memoryUsage(), getSpend: vi.fn(async () => { await budget.promise; return 0 }) }
    const { store, outcomes } = watchClaims(memoryTranslations())
    const server = await startServer(store, { usage })
    budget.release() // the over-limit reader's own call
    expect((await server.ask(SECOND, 'de', '192.0.2.50')).status).toBe(200)
    const held = gate()
    usage.getSpend.mockImplementation(async () => { await held.promise; return 0 })
    const over = server.ask(FIRST, 'fr', '192.0.2.50') // makes it; held in the budget read
    await vi.waitFor(() => expect(usage.getSpend).toHaveBeenCalledTimes(2))
    const waiting = server.ask(FIRST, 'fr', '198.51.100.60')
    await vi.waitFor(() => expect(outcomes.filter((o) => o === null)).toHaveLength(1))
    held.release()
    expect(await over).toMatchObject({ status: 429, body: { error: 'rate_limited' } })
    expect(await waiting).toMatchObject({ status: 502 })
    usage.getSpend.mockImplementation(async () => 0)
    expect(await server.ask(FIRST, 'fr', '198.51.100.60')).toMatchObject({ status: 200, body: { translation: `[French] ${storyOf(FIRST)}` } })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('a request with too little time left for the model makes no call and uses none of the allowance', async () => {
    vi.stubEnv('TRANSLATE_MAX_NEW_PER_HOUR', '1')
    vi.stubEnv('TRANSLATE_DEADLINE_MS', '6400') // the model and the store margin need 6.5 s
    const store = memoryTranslations()
    const hurried = await startServer(store)
    vi.stubEnv('TRANSLATE_DEADLINE_MS', undefined as unknown as string)
    await quietly(async (logged) => {
      expect(await hurried.ask(FIRST, 'de')).toMatchObject({ status: 502 })
      expect(failureLines(logged)[0]).toContain('no time left')
    })
    expect(provider).not.toHaveBeenCalled()
    const unhurried = await startServer(store)
    expect((await unhurried.ask(FIRST, 'de')).status).toBe(200)
  })
})

/** What every translation store promises (runtime.mjs memoryTranslations), checked on each store. */
function storeContract(name: string, makeStore: () => Promise<RuntimeTranslations>) {
  describe(`${name}: the rules every translation store keeps`, () => {
    const until = () => Date.now() + 60_000
    it('keeps an entry with when its English was read, and never replaces it with a translation of an older reading', async () => {
      const store = await makeStore()
      expect(await store.put(1, 'de', { hash: 'new', text: 'neu', sourceAt: 2000 }, until(), 100)).toBe(true)
      expect(await store.put(1, 'de', { hash: 'old', text: 'alt', sourceAt: 1000 }, until(), 100)).toBe(false)
      expect(await store.get(1, 'de')).toEqual({ hash: 'new', text: 'neu', sourceAt: 2000 })
      expect(await store.put(1, 'de', { hash: 'newer', text: 'neuer', sourceAt: 3000 }, until(), 100)).toBe(true)
      expect((await store.get(1, 'de'))?.text).toBe('neuer')
    })

    it('forgets a loan in every language, and one Kiva reported closed takes no new entry for a while', async () => {
      const store = await makeStore()
      await store.put(1, 'de', { hash: 'h1', text: 'eins' }, until(), 100)
      await store.put(1, 'ja', { hash: 'h1', text: 'いち' }, until(), 100)
      await store.put(2, 'de', { hash: 'h2', text: 'zwei' }, until(), 100)
      expect((await store.loanIds()).sort()).toEqual([1, 2])
      expect(await store.forget([1, 3])).toBe(1)
      expect(await store.get(1, 'ja')).toBeNull()
      expect(await store.loanIds()).toEqual([2])
      // Forgotten as not listed: a new entry is taken. Forgotten as closed: not.
      expect(await store.put(1, 'de', { hash: 'h1', text: 'eins' }, until(), 100)).toBe(true)
      await store.forget([1], { closedForMs: 60_000 })
      expect(await store.put(1, 'de', { hash: 'h1', text: 'eins' }, until(), 100)).toBe(false)
      expect(await store.get(1, 'de')).toBeNull()
      expect(await store.isClosed(1)).toBe(true)
      expect(await store.isClosed(2)).toBe(false)
    })

    it('deletes, for a sweep, only the entries written before its listing, leaving a loan\'s newer languages', async () => {
      const store = await makeStore()
      await store.put(1, 'de', { hash: 'h', text: 'vorher' }, until(), 100)
      await new Promise((r) => setTimeout(r, 5))
      const listedAt = Date.now()
      await new Promise((r) => setTimeout(r, 5))
      await store.put(1, 'ja', { hash: 'h', text: 'あと' }, until(), 100)
      expect(await store.forget([1], { writtenBefore: listedAt })).toBe(1)
      expect(await store.get(1, 'de')).toBeNull()
      expect((await store.get(1, 'ja'))?.text).toBe('あと')
    })

    it('takes a write that names its claim only while that claim is held', async () => {
      const store = await makeStore()
      const token = await store.claim('1:de:h', 40)
      expect(await store.put(1, 'de', { hash: 'h', text: 'früh' }, until(), 100, { slot: '1:de:h', token: token! })).toBe(true)
      expect(await store.put(1, 'fr', { hash: 'h', text: 'autre' }, until(), 100, { slot: '1:de:h', token: 'not-the-holder' })).toBe(false)
      await new Promise((r) => setTimeout(r, 80)) // the claim runs out before a late write lands
      expect(await store.put(1, 'ja', { hash: 'h', text: 'おそい' }, until(), 100, { slot: '1:de:h', token: token! })).toBe(false)
      expect(await store.get(1, 'ja')).toBeNull()
    })

    it('lets a translation of an older reading replace a newer one that has expired, while another language lives on', async () => {
      const store = await makeStore()
      await store.put(1, 'ja', { hash: 'h', text: 'ながい', sourceAt: 1 }, until(), 100)
      await store.put(1, 'de', { hash: 'new', text: 'neu', sourceAt: 2000 }, Date.now() + 40, 100)
      await new Promise((r) => setTimeout(r, 80))
      expect(await store.put(1, 'de', { hash: 'old', text: 'alt', sourceAt: 1000 }, until(), 100)).toBe(true)
      expect((await store.get(1, 'de'))?.text).toBe('alt')
    })

    it('lets each language of a loan go at its own time', async () => {
      const store = await makeStore()
      await store.put(1, 'de', { hash: 'h', text: 'bleibt' }, until(), 100)
      await store.put(1, 'ja', { hash: 'h', text: 'すぐ' }, Date.now() + 40, 100)
      await new Promise((r) => setTimeout(r, 80))
      expect(await store.get(1, 'ja')).toBeNull()
      expect((await store.get(1, 'de'))?.text).toBe('bleibt')
      expect(await store.loanIds()).toEqual([1])
    })

    it('lists the loans written before a time, for a sweep by a batch listed then', async () => {
      const store = await makeStore()
      await store.put(1, 'de', { hash: 'h', text: 't' }, until(), 100)
      expect(await store.loanIds(Date.now() - 60_000)).toEqual([])
      expect(await store.loanIds(Date.now() + 1)).toEqual([1])
    })

    it('drops expired entries before counting, so the oldest live ones go only when the store is truly full', async () => {
      const store = await makeStore()
      await store.put(1, 'de', { hash: 'h', text: 'old but live' }, until(), 2)
      await store.put(2, 'de', { hash: 'h', text: 'soon gone' }, Date.now() + 40, 2)
      await new Promise((r) => setTimeout(r, 80))
      expect(await store.get(2, 'de')).toBeNull()
      await store.put(3, 'de', { hash: 'h', text: 'new' }, until(), 2)
      expect((await store.loanIds()).sort()).toEqual([1, 3])
      await store.put(4, 'de', { hash: 'h', text: 'newest' }, until(), 2)
      expect((await store.loanIds()).sort()).toEqual([3, 4])
    })

    it('grants a claim to one holder at a time, released only by its holder or its time running out', async () => {
      const store = await makeStore()
      const token = await store.claim('1:de:abc', 60_000)
      expect(token).toBeTruthy()
      expect(await store.claim('1:de:abc', 60_000)).toBeNull()
      await store.release('1:de:abc', 'not-the-holder')
      expect(await store.claimed('1:de:abc')).toBe(true)
      await store.release('1:de:abc', token!)
      expect(await store.claimed('1:de:abc')).toBe(false)
      expect(await store.claim('1:de:abc', 40)).toBeTruthy()
      await new Promise((r) => setTimeout(r, 80))
      expect(await store.claimed('1:de:abc')).toBe(false)
    })

    it('counts within a window that ends by itself', async () => {
      const store = await makeStore()
      expect(await store.count('new:abc:1', 40)).toBe(1)
      expect(await store.count('new:abc:1', 40)).toBe(2)
      await new Promise((r) => setTimeout(r, 80))
      expect(await store.count('new:abc:1', 40)).toBe(1)
    })
  })
}

storeContract('memory', async () => memoryTranslations())

// The same store on a real Redis, through the module the Node server uses. Two
// connections are two dynos. Runs wherever redis-server is installed (this
// project's machines); elsewhere it says it was skipped.
const REDIS_SERVER = spawnSync('which', ['redis-server'], { encoding: 'utf8' }).stdout.trim()
if (!REDIS_SERVER) console.warn('sharedTranslations.test: redis-server not installed; the Redis store cases are SKIPPED, not passed')

type Client = any
let redisServer: ChildProcess | null = null
let redisPort = 0
const clients: Client[] = []
async function connect(): Promise<Client> {
  const { createClient } = await import('redis')
  const client = createClient({ socket: { host: '127.0.0.1', port: redisPort, reconnectStrategy: false }, RESP: 2 })
  client.on('error', () => {})
  await client.connect()
  clients.push(client)
  return client
}
async function dyno() {
  const { redisTranslations } = await import('../../server/redisTranslations.mjs')
  const client = await connect()
  return { store: redisTranslations(async () => client) as RuntimeTranslations, client }
}

describe.runIf(!!REDIS_SERVER)('the translations kept in Redis', () => {
  beforeAll(async () => {
    redisPort = 20000 + Math.floor(Math.random() * 20000)
    redisServer = spawn(REDIS_SERVER, ['--port', String(redisPort), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' })
    // Only the server this test started is ever flushed: its process id must answer on that port.
    const client = await vi.waitFor(() => connect(), { timeout: 5000, interval: 100 })
    const owner = /process_id:(\d+)/.exec(await client.info('server'))?.[1]
    if (Number(owner) !== redisServer.pid) throw new Error(`port ${redisPort} is another Redis (pid ${owner}); not touching it`)
  })
  afterEach(async () => {
    await clients[0].flushAll()
  })
  afterAll(async () => {
    await Promise.all(clients.map((c) => c.quit().catch(() => {})))
    redisServer?.kill()
  })

  it('a translation one dyno made is read by another, which makes no new translation call, and goes when the loan does', async () => {
    const a = await dyno()
    const b = await dyno()
    const one = await startServer(a.store)
    const two = await startServer(b.store)
    const made = await one.ask(FIRST, 'de')
    expect(made.body.cached).toBe(false)
    expect((await two.ask(FIRST, 'de')).body).toEqual({ translation: made.body.translation, cached: true })
    expect(provider).toHaveBeenCalledTimes(1)
    // Deflated on the way in, and set to go a day past the recorded loan's planned
    // expiration, which has passed: a day from now.
    const key = `kl:xlate:v1:loan:${FIRST}`
    expect(Math.abs((await a.client.pTTL(key)) - 24 * 60 * 60_000)).toBeLessThan(10_000)
    expect(String(await a.client.hGet(key, 'de'))).not.toContain('German')
  })

  it('two dynos asking at once make one translation call', async () => {
    const one = await startServer((await dyno()).store)
    const watched = watchClaims((await dyno()).store)
    const two = await startServer(watched.store)
    const held = gate()
    provider.mockImplementation(async (body) => {
      await held.promise
      return echo(body)
    })
    const first = one.ask(SECOND, 'nl')
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1))
    const second = two.ask(SECOND, 'nl')
    // Released only once the second dyno has tried for the translation and found it taken.
    await vi.waitFor(() => expect(watched.outcomes).toEqual([null]))
    held.release()
    expect((await Promise.all([first, second])).map((a) => a.status)).toEqual([200, 200])
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('while Redis fails, nothing is translated or charged; the reader is asked to try again', async () => {
    const { client } = await dyno()
    let broken = true
    const flaky = new Proxy(client, {
      get(target, prop) {
        const value = target[prop]
        if (typeof value !== 'function') return value
        return broken ? () => { throw new Error('connection lost') } : value.bind(target)
      },
    })
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    const server = await startServer(redisTranslations(async () => flaky, { restMs: 0 }))
    await quietly(async () => {
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 503, body: { error: 'unavailable' } })
    })
    expect(provider).not.toHaveBeenCalled()
    broken = false
    expect((await server.ask(FIRST, 'de')).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('keeps a loan\'s hash as long as its longest-lived language', async () => {
    const { store, client } = await dyno()
    await store.put(1, 'de', { hash: 'h', text: 'lang' }, Date.now() + 60 * 60_000, 100)
    await store.put(1, 'ja', { hash: 'h', text: 'みじかい' }, Date.now() + 60_000, 100)
    expect(await client.pTTL('kl:xlate:v1:loan:1')).toBeGreaterThan(59 * 60_000)
  })

  it('a sole language replaced with a shorter-lived one takes the hash\'s life down with it', async () => {
    const { store, client } = await dyno()
    await store.put(1, 'de', { hash: 'h', text: 'lang', sourceAt: 1 }, Date.now() + 60 * 60_000, 100)
    await store.put(1, 'de', { hash: 'h2', text: 'kurz', sourceAt: 2 }, Date.now() + 60_000, 100)
    expect(await client.pTTL('kl:xlate:v1:loan:1')).toBeLessThan(61_000)
  })

  it('a Redis that does not answer costs one call its wait, then calls are refused at once for a while', async () => {
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    let calls = 0
    const silent = new Proxy({}, { get: () => () => { calls++; return new Promise(() => {}) } })
    const store = redisTranslations(async () => silent, { waitMs: 50, restMs: 60_000 })
    const started = Date.now()
    await expect(store.get(8, 'de')).rejects.toHaveProperty('name', 'StoreUnavailable')
    await expect(store.claim('8:de:h', 1000)).rejects.toHaveProperty('name', 'StoreUnavailable')
    await expect(store.put(8, 'de', { hash: 'h', text: 'acht' }, Date.now() + 60_000, 10)).rejects.toHaveProperty('name', 'StoreUnavailable')
    expect(Date.now() - started).toBeLessThan(500)
    expect(calls).toBe(1)
    // And a connection that never comes up is the same.
    const neverConnects = redisTranslations(() => new Promise(() => {}), { waitMs: 50 })
    await expect(neverConnects.get(8, 'de')).rejects.toHaveProperty('name', 'StoreUnavailable')
  })

  it('a reader is answered within the deadline when Redis does not answer, and nothing is paid for', async () => {
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    const silent = new Proxy({}, { get: () => () => new Promise(() => {}) })
    const server = await startServer(redisTranslations(async () => silent))
    await quietly(async () => {
      const started = Date.now()
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 503, body: { error: 'unavailable' } })
      expect(Date.now() - started).toBeLessThan(5000)
    })
    expect(provider).not.toHaveBeenCalled()
  })

  it('a deletion sent while an earlier write has not landed lands after it, so the text does not come back', async () => {
    const a = await dyno()
    const admin = await connect()
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    const store = redisTranslations(async () => a.client, { waitMs: 100, restMs: 60_000 })
    await admin.sendCommand(['CLIENT', 'PAUSE', '400'])
    await expect(store.put(10, 'de', { hash: 'h', text: 'zehn' }, Date.now() + 60_000, 10)).rejects.toThrow()
    // Kiva reports it closed while Redis is still stalled, and the store is resting.
    await expect(store.forget([10], { closedForMs: 60_000 })).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 600))
    expect(await admin.exists('kl:xlate:v1:loan:10')).toBe(0)
    expect(await admin.exists('kl:xlate:v1:closed:10')).toBe(1)
  })

  it('a claim won after its caller stopped waiting is let go when it lands', async () => {
    const a = await dyno()
    const admin = await connect()
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    const store = redisTranslations(async () => a.client, { waitMs: 100 })
    await admin.sendCommand(['CLIENT', 'PAUSE', '400'])
    await expect(store.claim('11:de:h', 60_000)).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 600))
    expect(await admin.exists('kl:xlate:v1:claim:11:de:h')).toBe(0)
  })

  it('a closure one dyno recorded refuses another dyno\'s write', async () => {
    const a = (await dyno()).store
    const b = (await dyno()).store
    await a.forget([12], { closedForMs: 60_000 })
    expect(await b.isClosed(12)).toBe(true)
    expect(await b.put(12, 'de', { hash: 'h', text: 'zwölf' }, Date.now() + 60_000, 10)).toBe(false)
  })

  it('Redis configured but never connected is Redis failing, not a reason to work from memory', async () => {
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    const store = redisTranslations(async () => null, { configured: true })
    await expect(store.get(13, 'de')).rejects.toHaveProperty('name', 'StoreUnavailable')
    const server = await startServer(redisTranslations(async () => null, { configured: true }))
    await quietly(async () => {
      expect(await server.ask(FIRST, 'de')).toMatchObject({ status: 503, body: { error: 'unavailable' } })
    })
    expect(provider).not.toHaveBeenCalled()
  })

  it('the spend counter, read for a paid call, fails closed when Redis is configured but cannot be reached', async () => {
    vi.stubEnv('REDISCLOUD_URL', 'not a redis url')
    try {
      vi.resetModules()
      const { redisUsage } = await import('../../server/redisUsage.mjs')
      const usage = redisUsage()
      await expect(usage.getSpend('2026-12', { strict: true })).rejects.toThrow('configured but not connected')
      expect(await usage.getSpend('2026-12')).toBe(0) // the chat's own read is unchanged
    } finally {
      vi.stubEnv('REDISCLOUD_URL', undefined as unknown as string)
      vi.resetModules()
    }
  })

  it('counts a client’s requests with the window’s end set in the same step', async () => {
    const { store, client } = await dyno()
    expect(await store.count('new:abc:1', 60_000)).toBe(1)
    expect(await store.count('new:abc:1', 60_000)).toBe(2)
    expect(await client.pTTL('kl:xlate:v1:rate:new:abc:1')).toBeGreaterThan(50_000)
  })

  storeContract('Redis', async () => (await dyno()).store)

  it('without Redis configured, works from memory for the life of the process', async () => {
    const { redisTranslations } = await import('../../server/redisTranslations.mjs')
    const store = redisTranslations(async () => null)
    await store.put(5, 'de', { hash: 'h', text: 'fünf' }, Date.now() + 60_000, 10)
    expect(await store.get(5, 'de')).toMatchObject({ hash: 'h', text: 'fünf' })
  })
})
