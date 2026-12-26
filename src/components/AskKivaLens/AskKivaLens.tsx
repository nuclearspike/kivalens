import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ROUTES, matchRoute } from '../../../server/routeMap.mjs'
import { describePage } from './describePage'
import { useUtilsStore } from '../../stores/utilsStore'
import { balancesWhenLoaded, useCriteriaStore } from '../../stores/criteriaStore'
import { useLoanStore } from '../../stores/loanStore'
import type { Criteria } from '../../types'
import ReactMarkdown from 'react-markdown'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, PieChart, Pie, Cell } from 'recharts'
import { sameSearch } from '../../lib/arrival'
import { currentSubset, visibleLoans } from '../../lib/savedMatches'
import { basketPlan, BASKET_MAX } from '../../lib/basketPlan'
import { reasonOf, reportProblem } from '../../lib/reportProblem'
import { applyAssistantOptions, readAssistantOptions } from '../../lib/browserOptions'
import { lsj } from '../../lib/localStorage'
import { streamChat, type ChatEvent, type ChatMessage, type ChartSpec } from '../../api/aiChat'
import { WELCOME_PROMPT, WELCOME_REPLY } from '../../lib/askKivaLensWelcome'
import { readAskKivaLensStorage, writeAskKivaLensStorage } from '../../lib/applicationStorage'
import { useI18n } from '../../i18n'
import { feedbackFromChatReport, openFeedbackWithChatReport } from '../../lib/chatReport'
import './AskKivaLens.scss'

const CHART_COLORS = ['#2C8C5E', '#5BA882', '#8AC4A6', '#1f6b46', '#3a9e6d', '#7bbf9b', '#b9dfca', '#155138']

// Per-browser id used to group a user's turns in the server digest.
function newClientId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : 'c-' + Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// Never render images in chat (the model occasionally tries to embed a base64
// chart; real charts come through render_chart). Strip them defensively.
const MD_COMPONENTS = { img: () => null }

const GREETING = 'ai_chat_greeting'

const CHAT_KEY = 'AskKivaLensChat'

type Bubble = ChatMessage & { interrupted?: boolean; chart?: ChartSpec }
type SavedChat = { messages?: Bubble[]; open?: boolean; savedAt?: number }

// Restore the persisted chat only on a genuine browser refresh (saved within this
// window), not when returning to a stale session.
const CHAT_RESTORE_TTL_MS = 2 * 60 * 1000

function Eyes() {
  return (
    <span className="ask-kl-eyes" aria-hidden="true">
      <span className="ask-kl-eye">
        <span className="ask-kl-pupil" />
      </span>
      <span className="ask-kl-eye">
        <span className="ask-kl-pupil" />
      </span>
    </span>
  )
}

function Ellipses({ label }: { label: string }) {
  return (
    <div className="ask-kl-ellipses" aria-label={label}>
      <span className="ask-kl-ellipse" />
      <span className="ask-kl-ellipse" />
      <span className="ask-kl-ellipse" />
    </div>
  )
}

// Pie slice labels = the category NAME (recharts' default/string label shows the
// value). Custom renderer reads name from props (payload fallback for v3).
type PieLabelProps = { x?: number; y?: number; textAnchor?: string; name?: string; payload?: { name?: string } }
function renderPieLabel(p: PieLabelProps) {
  const name = p.name ?? p.payload?.name ?? ''
  if (!name) return null
  return (
    <text
      x={p.x}
      y={p.y}
      textAnchor={(p.textAnchor as 'start' | 'middle' | 'end') ?? 'middle'}
      dominantBaseline="central"
      fontSize={11}
      fill="#15352b"
    >
      {name}
    </text>
  )
}

// An inline chart the AI chose to render.
function ChartBubble({ spec }: { spec: ChartSpec }) {
  const { sector } = useI18n()
  const data = spec.data.slice(0, 12).map((item) => ({ ...item, name: sector(item.name) }))
  const height = spec.type === 'pie' ? 200 : Math.max(150, data.length * 26)
  return (
    <div className="ask-kl-chart">
      {spec.title ? <div className="ask-kl-chart-title">{spec.title}</div> : null}
      <ResponsiveContainer width="100%" height={height}>
        {spec.type === 'pie' ? (
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="name" outerRadius={70} label={renderPieLabel} labelLine>
              {data.map((_, i) => (
                <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
              ))}
            </Pie>
            <Tooltip />
          </PieChart>
        ) : (
          <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} />
            <Tooltip />
            <Bar dataKey="value" fill="var(--kl-green)" radius={[0, 4, 4, 0]} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  )
}

export default function AskKivaLens() {
  const { t, tx, locale, currency } = useI18n()
  const open = useUtilsStore((s) => s.askKlOpen)
  const askKlSeed = useUtilsStore((s) => s.askKlSeed)
  const disabled = useUtilsStore((s) => s.aiWidgetDisabled)
  const setDisabled = useUtilsStore((s) => s.setAiWidgetDisabled)
  const [notice, setNotice] = useState<'shown' | 'focused'>()
  const aiServerEnabled = useUtilsStore((s) => s.aiServerEnabled)
  const setAiServerEnabled = useUtilsStore((s) => s.setAiServerEnabled)
  const openAskKl = useUtilsStore((s) => s.openAskKl)
  const closeAskKl = useUtilsStore((s) => s.closeAskKl)

  const rootRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const streamRef = useRef('')
  const navigate = useNavigate()
  const rafRef = useRef<number | null>(null)
  // Snapshot the persisted chat ONCE so the mount effects don't race the save
  // effect. Only RESTORE it on a genuine browser refresh — i.e. saved within the
  // last 2 minutes. Closed longer than that = a new session: start fresh and drop
  // the stale copy.
  const [savedChat] = useState<SavedChat>(() => {
    const s = lsj.get<SavedChat>(CHAT_KEY)
    if (s && s.savedAt && Date.now() - s.savedAt <= CHAT_RESTORE_TTL_MS) return s
    if (s && (s.messages?.length || s.open)) {
      try {
        localStorage.removeItem(CHAT_KEY)
      } catch {
        /* ignore */
      }
    }
    return {}
  })
  // Stable per-browser id so the server can group a user's turns in the digest.
  const [clientId, setClientId] = useState<string>(() => {
    const saved = lsj.get<{ id?: string }>('AskKivaLensClientId')
    if (saved.id) return saved.id
    const id = newClientId()
    lsj.set('AskKivaLensClientId', { id })
    return id
  })

  const [messages, setMessages] = useState<Bubble[]>(() => savedChat.messages ?? [])
  const [streaming, setStreaming] = useState('')
  const [loading, setLoading] = useState(false)
  const [input, setInput] = useState('')

  // Eyes follow the cursor (cross-eyed when it's between them). Pure DOM.
  useEffect(() => {
    const root = rootRef.current
    if (disabled || !root || typeof window === 'undefined') return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const MAX = 5 // max pupil travel within the eye (px) — reaches the inner edge so it goes fully cross-eyed
    // Coalesce to one DOM write per animation frame. A raw mousemove listener
    // fires ~60-120x/sec and each call wrote 4 inline-style props (2 eyes x 2
    // vars) — a continuous style-attr mutation + repaint storm. rAF batching
    // collapses that to <=4 writes per frame, only while the cursor moves.
    let raf = 0
    let last: MouseEvent | null = null
    const apply = () => {
      raf = 0
      const e = last
      if (!e) return
      root.querySelectorAll<HTMLElement>('.ask-kl-eye').forEach((el) => {
        const r = el.getBoundingClientRect()
        const dx = e.clientX - (r.left + r.width / 2)
        const dy = e.clientY - (r.top + r.height / 2)
        const dist = Math.hypot(dx, dy)
        // Move the pupil ALONG the direction of the cursor (its true angle), travel
        // saturating to MAX quickly (by ~the eye-to-eye distance) so a cursor right
        // BETWEEN the eyes pulls both pupils fully inward — cross-eyed, no white gap.
        // Clamping each axis independently locked the pupil in the corner (~45deg);
        // normalizing the vector keeps the real angle so the eyes zero in on it.
        const reach = dist > 0 ? Math.min(dist / 2, MAX) / dist : 0
        el.style.setProperty('--kl-px', `${dx * reach}px`)
        el.style.setProperty('--kl-py', `${dy * reach}px`)
      })
    }
    const onMove = (e: MouseEvent) => {
      last = e
      if (raf === 0) raf = requestAnimationFrame(apply)
    }
    window.addEventListener('mousemove', onMove, { passive: true })
    return () => {
      window.removeEventListener('mousemove', onMove)
      if (raf) cancelAnimationFrame(raf)
    }
    // aiServerEnabled is included so tracking attaches the moment the launcher
    // chip appears (not only after the panel opens).
  }, [open, disabled, aiServerEnabled])

  // Keep the latest message in view.
  useEffect(() => {
    if (open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [messages, streaming, open, loading])

  const flushStreaming = useCallback(() => {
    rafRef.current = null
    setStreaming(streamRef.current)
  }, [])

  // Commit the in-progress streamed text as a message (on done, and before
  // inserting an inline element like a chart so ordering stays correct).
  const commitStreaming = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    const t = streamRef.current.trim()
    streamRef.current = ''
    setStreaming('')
    if (t) setMessages((m) => [...m, { role: 'assistant', content: t }])
  }, [])

  // Wipe the conversation and start fresh ("Reset chat" button / reset_chat tool).
  const resetChat = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    streamRef.current = ''
    setStreaming('')
    setMessages([])
    setInput('')
    setLoading(false)
    try {
      localStorage.removeItem('AskKivaLensChat')
    } catch {
      /* ignore */
    }
    // Detach from the old conversation: a fresh id so new turns aren't grouped
    // with the cleared chat in the server digest. (Server logs aren't deleted
    // here — they're the analytics record and the daily digest wipes them.)
    const id = newClientId()
    lsj.set('AskKivaLensClientId', { id })
    setClientId(id)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  const send = useCallback(
    (text: string) => {
      const msg = text.trim()
      if (!msg || loading) return
      // The "Need help getting started?" CTA sends one fixed prompt. Answer it
      // locally with a canned reply — no OpenAI call — so clicking the button
      // never burns credits. A real follow-up the user then types hits the model.
      if (msg === t(WELCOME_PROMPT)) {
        setMessages([
          ...messages,
          { role: 'user', content: msg } as Bubble,
          { role: 'assistant', content: t(WELCOME_REPLY) } as Bubble,
        ])
        setInput('')
        return
      }
      const history = [...messages, { role: 'user', content: msg } as Bubble]
      setMessages(history)
      setInput('')
      setLoading(true)
      streamRef.current = ''
      setStreaming('')

      const ac = new AbortController()
      abortRef.current = ac
      const lenderId = useUtilsStore.getState().lenderId || null
      const criteria = useCriteriaStore.getState().lastKnown
      const loanState = useLoanStore.getState()
      const selectedLoanId = loanState.selectedId ?? null

      const group = currentSubset()
      const visible = visibleLoans(loanState.filteredLoans, group)
      const onSearch = matchRoute(window.location.pathname)?.id === 'search'
      let appliedBulk = false
      let expectedBasket = loanState.basket
      let expectedGroup = group
      let expectedCriteria = criteria
      const stalePlan = (reason: string) => {
        reportProblem('Apply assistant basket plan: ' + reason)
        ac.abort()
        streamRef.current = t('basket_plan_stale')
        commitStreaming()
        setLoading(false)
        abortRef.current = null
      }
      const onEvent = (e: ChatEvent) => {
        if (ac.signal.aborted) return
        switch (e.type) {
          case 'token':
            streamRef.current += e.text
            if (rafRef.current == null) rafRef.current = requestAnimationFrame(flushStreaming)
            break
          case 'apply_criteria':
            useCriteriaStore.getState().setCriteria(e.criteria as Criteria)
            expectedGroup = currentSubset()
            expectedCriteria = useCriteriaStore.getState().lastKnown
            break
          case 'save_search':
            useCriteriaStore.getState().saveSearch(e.name)
            break
          case 'open_lender_modal':
            useUtilsStore.getState().openLenderIdModal()
            break
          case 'set_lender_id':
            useUtilsStore.getState().setLenderId(e.lenderId)
            break
          case 'open_url':
            window.open(e.url, '_blank', 'noopener,noreferrer')
            break
          case 'add_to_basket':
          case 'bulk_add': {
            if (e.type === 'bulk_add' && appliedBulk) return
            const current = useLoanStore.getState()
            const subset = currentSubset()
            if (expectedBasket !== current.basket) return stalePlan('basket changed')
            if (expectedGroup !== subset) return stalePlan('result group changed')
            if (!sameSearch(useCriteriaStore.getState().lastKnown, expectedCriteria)) return stalePlan('criteria changed')
            if ((useUtilsStore.getState().lenderId || null) !== lenderId) return stalePlan('account changed')
            const results = visibleLoans(current.filteredLoans, subset)
            if (e.type === 'bulk_add') {
              // Verify every row again against the current preview before one atomic add.
              const amount = e.items.reduce((sum, item) => sum + item.amount, 0)
              const plan = basketPlan(results, current.basket, [], amount, 'sort')
              if (!plan.length || plan.length !== e.items.length) return stalePlan('loan availability changed')
              if (plan.some((row, index) => row.id !== e.items[index].loanId)) return stalePlan('results changed')
              if (plan.some((row, index) => row.amount !== e.items[index].amount)) return stalePlan('amount changed')
              current.batchAddToBasket(plan.map(row => ({ loan_id: row.id, amount: row.amount })))
            } else {
              if ((subset && !results.some(l => l.id === e.loanId)) || current.getLoan(e.loanId)?.status !== 'fundraising' ||
                  current.basket.reduce((sum, item) => sum + item.amount, 0) >= BASKET_MAX) return stalePlan('loan unavailable or basket full')
              current.addToBasket(e.loanId)
            }
            expectedBasket = useLoanStore.getState().basket
            if (expectedBasket === current.basket) return stalePlan('basket did not change')
            if (e.type === 'bulk_add') appliedBulk = true
            const before = current.basket.reduce((sum, item) => sum + item.amount, 0)
            const after = expectedBasket.reduce((sum, item) => sum + item.amount, 0)
            const money = (n: number) => currency(n, { min: 0, max: 2 })
            const content = t('basket_change_summary', { before: money(before), added: money(after - before), after: money(after) })
            setMessages(m => [...m, { role: 'assistant', content }])
            break
          }
          case 'toggle_notify':
            useCriteriaStore.getState().toggleNotifyOnNew(e.name)
            break
          case 'point_at':
            useUtilsStore.getState().showCallout(e.target, e.message)
            break
          case 'navigate': {
            // The page the assistant names IS the route id, so there is no
            // second table to keep in step; a page it cannot name is ignored.
            const route = ROUTES.find((r) => !r.param && r.id === e.page)
            if (route) navigate(route.path)
            break
          }
          case 'set_options':
            try {
              applyAssistantOptions(e.options)
            } catch (error) {
              reportProblem('Change assistant options: ' + reasonOf(error))
              ac.abort()
              streamRef.current = t('assistant_options_failed')
              commitStreaming()
              setLoading(false)
              abortRef.current = null
            }
            break
          case 'switch_tab': {
            const guideRss = e.tab === 'rss'
            useUtilsStore.getState().setAiCriteriaTab(e.tab, guideRss)
            if (guideRss && matchRoute(window.location.pathname)?.id !== 'search') navigate('/search')
            break
          }
          case 'remove_from_basket':
            useLoanStore.getState().removeFromBasket(e.loanId)
            expectedBasket = useLoanStore.getState().basket
            break
          case 'clear_basket':
            useLoanStore.getState().clearBasket()
            expectedBasket = useLoanStore.getState().basket
            break
          case 'open_feedback':
            // A problem reported in chat goes where every report goes (src/lib/chatReport.ts).
            openFeedbackWithChatReport(feedbackFromChatReport(e, t))
            break
          case 'application_storage_set':
            writeAskKivaLensStorage(e.key, e.value)
            break
          case 'reset_chat':
            // AI-triggered "start over": clear prior turns; the fresh-start
            // greeting it streams next becomes the new first message.
            if (rafRef.current != null) {
              cancelAnimationFrame(rafRef.current)
              rafRef.current = null
            }
            setMessages([])
            streamRef.current = ''
            setStreaming('')
            try {
              localStorage.removeItem('AskKivaLensChat')
            } catch {
              /* ignore */
            }
            break
          case 'load_search':
            useCriteriaStore.getState().loadSearch(e.name)
            break
          case 'delete_search':
            useCriteriaStore.getState().deleteSearch(e.name)
            break
          case 'reset_criteria':
            useCriteriaStore.getState().startFresh()
            expectedGroup = currentSubset()
            expectedCriteria = useCriteriaStore.getState().lastKnown
            break
          case 'chart':
            commitStreaming()
            setMessages((m) => [...m, { role: 'assistant', content: '', chart: e.chart }])
            break
          case 'error':
            streamRef.current += (streamRef.current ? '\n\n' : '') + e.message
            break
          case 'done':
            commitStreaming()
            setLoading(false)
            abortRef.current = null
            break
          default: {
            // A ChatEvent with no case above is a type error here; chatEvents.test.ts checks the server's side.
            const unhandled: never = e
            void unhandled
          }
        }
      }

      void streamChat(
        {
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          locale,
          lenderId,
          criteria,
          shownCount: visible.length,
          showRssTab: useUtilsStore.getState().showRssTab,
          options: readAssistantOptions(),
          // Public catalog IDs stay between the browser and our tools. Even an
          // empty selection must not widen back to the unfiltered server catalog.
          ...(group || (onSearch && !loanState.downloading) ? { visibleLoanIds: visible.map(l => l.id) } : {}),
          totalCount: loanState.loanCount,
          selectedLoanId,
          page: describePage(),
          basket: loanState.basket.map((b) => ({ loanId: b.loan_id, amount: b.amount })),
          savedSearches: useCriteriaStore.getState().getSavedSearchNames(),
          savedSearchesNeedingLenderId: lenderId
            ? []
            : useCriteriaStore.getState().getSavedSearchNames().filter((n) => balancesWhenLoaded(useCriteriaStore.getState().savedSearches[n])),
          applicationStorage: readAskKivaLensStorage(),
          clientId,
        },
        { onEvent, signal: ac.signal },
      )
    },
    [loading, messages, flushStreaming, commitStreaming, clientId, t, locale, navigate, currency],
  )

  // Auto-send a seed prompt (the no-results "Ask KivaLens for a suggestion"
  // button, the Getting Started CTA, etc.). Watching askKlSeed — not just open —
  // matters: when the panel is ALREADY open at click time, `open` never
  // transitions, so keying solely on it dropped the seed and nothing happened.
  useEffect(() => {
    if (!open) return
    // Focus the message box as soon as the panel opens.
    requestAnimationFrame(() => inputRef.current?.focus())
    if (!askKlSeed) return
    const seed = useUtilsStore.getState().consumeAskKlSeed()
    if (seed) send(seed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, askKlSeed])

  const stopStream = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    const partial = streamRef.current.trim()
    if (partial) setMessages((m) => [...m, { role: 'assistant', content: partial, interrupted: true }])
    streamRef.current = ''
    setStreaming('')
    setLoading(false)
  }, [])

  useEffect(() => () => {
    abortRef.current?.abort()
    // A frame already asked for, to show streamed text, would set state on a chat that has gone.
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
  }, [])

  // Global server switch (ASK_KIVALENS_ENABLED + key present). Hide everything if off.
  useEffect(() => {
    let active = true
    fetch('/api/ai-enabled')
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((j) => active && setAiServerEnabled(!!j.enabled))
      .catch(() => active && setAiServerEnabled(false))
    return () => {
      active = false
    }
  }, [setAiServerEnabled])

  // Remember the conversation across reloads, stamping the last-activity time.
  // On mount we only RESTORE it if that stamp is within CHAT_RESTORE_TTL_MS (a
  // genuine refresh during active use), else we start fresh — so returning to a
  // window that's been idle/closed >2 min does not reload the old chat.
  //
  // Debounced 500ms: setMerge re-serializes the whole transcript on every
  // committed message and open/close, so bursts (e.g. a turn finishing then the
  // view scrolling) collapse into a single write. The latest messages/open are
  // captured per render, and the cleanup clears the pending timer, so the flush
  // always reflects the newest state. A genuine refresh recovers the last
  // flushed copy (well within the 2-min TTL); at most the final <500ms of
  // activity is unsaved, which is harmless for restore.
  useEffect(() => {
    const t = setTimeout(() => {
      lsj.setMerge(CHAT_KEY, { messages, open, savedAt: Date.now() })
    }, 500)
    return () => clearTimeout(t)
  }, [messages, open])
  useEffect(() => {
    if (savedChat.open) openAskKl()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pause the timeout while a keyboard user is on the link or dismiss button.
  useEffect(() => {
    if (notice !== 'shown') return
    const timer = window.setTimeout(() => setNotice(undefined), 10000)
    return () => window.clearTimeout(timer)
  }, [notice])

  // A change via Options must not replay the last Hide notice.
  if (!disabled && notice) setNotice(undefined)
  if (aiServerEnabled !== true || (disabled && !notice)) return null

  const dismissNotice = () => setNotice(undefined)

  return (
    <div className="ask-kl" ref={rootRef}>
      <div role="status" className="ask-kl-status">
        {disabled && notice && (
          <div className="ask-kl-notice" onFocus={() => setNotice('focused')} onBlur={() => setNotice('shown')}
            onKeyDown={e => { if (e.key === 'Escape') dismissNotice() }}>
            <span>{tx('ask_hidden', {
              options: <Link to="/options#ai-assistant" onClick={dismissNotice}>{t('options')} → {t('ai_assistant')}</Link>,
            })}</span>
            <button type="button" aria-label={t('dismiss')} title={t('dismiss')} onClick={dismissNotice}>
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M2 2l12 12M14 2L2 14" />
              </svg>
            </button>
          </div>
        )}
      </div>
      {!open && !disabled && (
        <div className="ask-kl-launcher" role="group" aria-label={t('ask_kivalens')}>
          <button type="button" className="ask-kl-chip" aria-label={t('open_kivalens_ai_assistant')} onClick={() => openAskKl()}>
            <Eyes />
            <span>{t('ask_kivalens')}</span>
          </button>
          <button type="button" className="ask-kl-hide" onClick={() => {
            setDisabled(true)
            setNotice('shown')
          }}>{t('hide')}</button>
        </div>
      )}
      {open && (
        <div className="ask-kl-panel" role="dialog" aria-label={t('kivalens_ai_assistant')}>
          <div
            className="ask-kl-header"
            onClick={() => closeAskKl()}
            title={t('click_minimize')}
          >
            <Eyes />
            <strong className="ask-kl-title">{t('ask_kivalens')}</strong>
            <span className="ask-kl-beta">{t('beta')}</span>
            <span className="ask-kl-badge">{t('ai')}</span>
            <button type="button" className="ask-kl-close" aria-label={t('minimize')} onClick={() => closeAskKl()}>
              ×
            </button>
          </div>
          <div className="ask-kl-body" ref={bodyRef}>
            {messages.length === 0 && !streaming && !loading && <div className="ask-kl-msg">{t(GREETING)}</div>}
            {messages.map((m, i) => (
              <div
                key={i}
                className={m.role === 'user' ? 'ask-kl-msg-user' : m.chart ? 'ask-kl-msg ask-kl-msg-chart' : 'ask-kl-msg'}
              >
                {m.role === 'user' ? (
                  m.content
                ) : m.chart ? (
                  <ChartBubble spec={m.chart} />
                ) : (
                  <ReactMarkdown components={MD_COMPONENTS}>{m.content}</ReactMarkdown>
                )}
                {m.interrupted && <span className="ask-kl-interrupted"> ({t('interrupted')})</span>}
              </div>
            ))}
            {streaming && (
              <div className="ask-kl-msg">
                <ReactMarkdown components={MD_COMPONENTS}>{streaming}</ReactMarkdown>
              </div>
            )}
            {loading && !streaming && <Ellipses label={t('kivalens_ai_thinking')} />}
          </div>
          <form
            className="ask-kl-foot"
            onSubmit={(e) => {
              e.preventDefault()
              send(input)
            }}
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              placeholder={t('ask_about_finding_loans_ellipsis')}
              aria-label={t('message_kivalens_assistant')}
              onChange={(e) => setInput(e.target.value)}
            />
            {loading ? (
              <button type="button" className="ask-kl-send" aria-label={t('stop')} onClick={stopStream}>
                ■
              </button>
            ) : (
              <button type="submit" className="ask-kl-send" aria-label={t('send')}>
                ↑
              </button>
            )}
          </form>
          <div
            className="ask-kl-disclosure"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
          >
            <button
              type="button"
              onClick={resetChat}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--kl-green-text)',
                cursor: 'pointer',
                font: 'inherit',
                padding: 0,
                textDecoration: 'underline',
                whiteSpace: 'nowrap',
              }}
            >
              ↺ {t('reset_chat')}
            </button>
            <span>
              {t('chats_logged')} · <Link to="/privacy">{t('privacy')}</Link>
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
