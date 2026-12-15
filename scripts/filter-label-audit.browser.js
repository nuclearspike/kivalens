// In-page check that every label in a filter panel can be read whole: nothing cut
// off, nothing run under a control, nothing shortened without its hover.
//
// Run it in the page at each width and language worth checking:
//   const { filterLabelAudit } = await import('/@fs/<repo>/scripts/filter-label-audit.browser.js')
//   filterLabelAudit()   // -> { viewport, lang, panels: [...], problems: [...], ok }
//
// A panel is the Partners page's filter column or the Search page's open criteria
// tab. It is read as drawn, with no knowledge of how the rows are built, so the same
// check judges any layout: a piece of text is a problem when
//   - `spills`: it is wider than the box it sits in (a word too long for its column),
//   - `broken`: a line ends in the middle of a word (letters on both sides of the break),
//   - `covers`: it shares pixels with a control (a slider, a dropdown, a button),
//   - `cut`: a scrolling or clipping ancestor hides part of it sideways,
//   - `shortened`: it ends in an ellipsis and offers no hover with the whole of it.
// A control is a problem when it is `cut` the same way, and a button when its own
// words are wider than it (`spills`). `sideways` says whether the page, or a panel's
// own scroller, scrolls sideways.

const describe = (el) =>
  el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '')

const CONTROLS = '.rc-slider, .kl-range-hist, .Select__control, button, input, select, textarea'
const round = (n) => Math.round(n * 10) / 10
const drawn = (el) => {
  if (!el.getClientRects().length) return false
  const style = getComputedStyle(el)
  return style.visibility !== 'hidden' && style.display !== 'none'
}

/** The filter panels on this page: the Partners filter column, the open criteria tab. */
export function filterPanels() {
  const panels = []
  const partners = document.querySelector('.kl-filter-actions')?.parentElement
  if (partners) panels.push({ name: 'partners', root: partners })
  const tabs = document.querySelector('[data-aikl="criteria-tabs"]')
  if (tabs && drawn(tabs)) panels.push({ name: 'search:' + (tabs.querySelector('[role=tab][aria-selected=true], .nav-link.active')?.textContent.trim() ?? ''), root: tabs })
  // The rows of buttons that stand over the criteria and over the results.
  // A hidden criteria column stays mounted. Its switcher moves to the results header.
  const switcher = [...document.querySelectorAll('.kl-search-switcher')].find(drawn)
  if (switcher) panels.push({ name: 'search switcher', root: switcher })
  const resultsHeader = document.querySelector('.btn-group.top-only')
  if (resultsHeader) panels.push({ name: 'results header', root: resultsHeader })
  return panels
}

/** The nearest ancestor that lays text out as a block: the box a line of text has to fit in. */
function boxOf(el) {
  let box = el
  while (box.parentElement && getComputedStyle(box).display === 'inline') box = box.parentElement
  return box
}

function lineRects(el) {
  const rects = []
  for (const node of el.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const r of range.getClientRects()) if (r.width > 0.5 && r.height > 0.5) rects.push(r)
  }
  return rects
}

// Scripts written without spaces, where a line may end between any two characters.
const UNSPACED = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/
const LETTER = /[\p{L}\p{N}]/u

/** Words a line break cuts in two: the text either side of each such break. */
function brokenWords(el) {
  const found = []
  for (const node of el.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE) continue
    const text = node.textContent
    const range = document.createRange()
    let lastTop = null
    for (let i = 0; i < text.length; i++) {
      if (!text[i].trim()) continue
      range.setStart(node, i)
      range.setEnd(node, i + 1)
      const rect = range.getClientRects()[0]
      if (!rect) continue
      if (lastTop !== null && rect.top > lastTop + rect.height / 2 && i > 0) {
        const before = text[i - 1]
        const after = text[i]
        if (LETTER.test(before) && LETTER.test(after) && !UNSPACED.test(before) && !UNSPACED.test(after)) {
          found.push(text.slice(Math.max(0, i - 12), i) + '|' + text.slice(i, i + 12))
        }
      }
      lastTop = rect.top
    }
  }
  return found
}

/** How far a rect reaches past whatever clips it sideways (a scroller or clipping ancestor), in px. */
function cutBy(rect, el) {
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const style = getComputedStyle(p)
    if (style.overflowX === 'visible') continue
    const outer = p.getBoundingClientRect()
    const left = outer.left + p.clientLeft
    const right = left + p.clientWidth
    const past = Math.max(rect.right - right, left - rect.left)
    if (past > 0.5) return { by: describe(p), px: round(past) }
  }
  return null
}

const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

function auditPanel({ name, root }) {
  const problems = []
  // The tab strip over the criteria is left out: on a phone it scrolls sideways by design.
  const controls = [...root.querySelectorAll(CONTROLS)].filter((el) => drawn(el) && !el.closest('.nav-tabs'))
  const texts = []
  for (const el of root.querySelectorAll('*')) {
    if (!drawn(el) || el.closest(CONTROLS) || el.closest('.nav-tabs')) continue
    const lines = lineRects(el)
    if (lines.length) texts.push({ el, lines })
  }

  for (const { el, lines } of texts) {
    const text = el.textContent.trim().replace(/\s+/g, ' ').slice(0, 60)
    const box = boxOf(el)
    const boxRect = box.getBoundingClientRect()
    const boxStyle = getComputedStyle(box)
    const at = { panel: name, text, element: describe(el) }

    const spill = Math.max(...lines.map((r) => Math.max(r.right - boxRect.right, boxRect.left - r.left)))
    const clipsItself = boxStyle.overflowX !== 'visible'
    if (spill > 0.5 && !clipsItself) problems.push({ ...at, kind: 'spills', px: round(spill), box: describe(box), boxWidth: round(boxRect.width) })

    const broken = brokenWords(el)
    if (broken.length) problems.push({ ...at, kind: 'broken', at: broken[0], boxWidth: round(boxRect.width) })

    if (clipsItself && box.scrollWidth > box.clientWidth + 0.5) {
      const hover = el.closest('[title]')?.getAttribute('title')
      if (!hover) problems.push({ ...at, kind: 'shortened', shown: box.clientWidth, needed: box.scrollWidth })
    }

    for (const control of controls) {
      if (control.contains(el) || el.contains(control) || box.contains(control)) continue
      const controlRect = control.getBoundingClientRect()
      const shared = Math.max(...lines.map((r) => overlap(r, controlRect)))
      if (shared > 1) {
        problems.push({ ...at, kind: 'covers', control: describe(control), px2: Math.round(shared) })
        break
      }
    }

    if (!clipsItself) {
      const cut = lines.map((r) => cutBy(r, el)).find(Boolean)
      if (cut) problems.push({ ...at, kind: 'cut', ...cut })
    }
  }

  for (const control of controls) {
    const label = (control.getAttribute('aria-label') ?? control.textContent ?? '').trim().slice(0, 40)
    const cut = cutBy(control.getBoundingClientRect(), control)
    if (cut) problems.push({ panel: name, kind: 'cut', element: describe(control), text: label, ...cut })
    // A button's own words: wider than the button, they are cut off or hang out of it.
    if (control.matches('button, .btn') && control.scrollWidth > control.clientWidth + 1) {
      problems.push({ panel: name, kind: 'spills', element: describe(control), text: label, px: control.scrollWidth - control.clientWidth, boxWidth: control.clientWidth })
    }
  }

  // What a chosen value looks like: its chip, and whether all of it shows.
  const chips = [...root.querySelectorAll('.Select__multi-value__label, .Select__single-value')].filter(drawn).map((chip) => ({
    text: chip.textContent.trim(),
    shown: chip.clientWidth,
    needed: chip.scrollWidth,
    whole: chip.scrollWidth <= chip.clientWidth + 0.5,
    hover: chip.closest('[title]')?.getAttribute('title') ?? null,
  }))
  for (const chip of chips) if (!chip.whole && !chip.hover) problems.push({ panel: name, kind: 'shortened', text: chip.text, element: 'chip', shown: chip.shown, needed: chip.needed })

  // The panel's own scroller, if it has one, must not scroll sideways either.
  let sideways = null
  for (let p = root; p && p !== document.documentElement; p = p.parentElement) {
    const style = getComputedStyle(p)
    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 0.5) {
      sideways = { scroller: describe(p), px: p.scrollWidth - p.clientWidth }
      problems.push({ panel: name, kind: 'sideways', element: describe(p), px: p.scrollWidth - p.clientWidth })
      break
    }
  }

  // How the rows are laid out, for the record: a label beside its control or above it.
  const labels = [...root.querySelectorAll('label.form-label')].filter(drawn)
  let beside = 0
  let above = 0
  for (const label of labels) {
    const row = label.closest('.kl-field, .row')
    const control = row && [...row.querySelectorAll(CONTROLS)].filter(drawn)[0]
    if (!control) continue
    if (label.getBoundingClientRect().bottom <= control.getBoundingClientRect().top + 0.5) above++
    else beside++
  }
  const selects = [...root.querySelectorAll('.Select__control')].filter(drawn).map((s) => s.getBoundingClientRect().width)
  const sliders = [...root.querySelectorAll('.rc-slider')].filter(drawn).map((s) => s.getBoundingClientRect().width)
  const rootRect = root.getBoundingClientRect()
  // For the record: the label column the rows share when labels sit beside their controls, the
  // widest Any/All/None switch, and how many dropdowns have dropped under their switch.
  const rows = root.querySelector('.kl-fields-rows')
  const columns = rows ? getComputedStyle(rows).gridTemplateColumns.split(' ') : []
  const switches = [...root.querySelectorAll('.kl-field-pair > .dropdown > .dropdown-toggle')].filter(drawn)
  const dropped = [...root.querySelectorAll('.kl-field-pair')].filter((pair) => {
    const first = pair.firstElementChild
    const grow = pair.querySelector(':scope > .kl-field-grow')
    return drawn(pair) && first && grow && first !== grow && grow.getBoundingClientRect().top >= first.getBoundingClientRect().bottom - 0.5
  }).length
  return {
    name,
    width: round(rootRect.width),
    panelWidth: rows ? round(rows.getBoundingClientRect().width) : null,
    labelColumn: columns.length === 2 ? round(parseFloat(columns[0])) : null,
    widestSwitch: switches.length ? round(Math.max(...switches.map((s) => s.getBoundingClientRect().width))) : null,
    droppedDropdowns: dropped,
    labels: labels.length,
    beside,
    above,
    narrowestSelect: selects.length ? round(Math.min(...selects)) : null,
    narrowestSlider: sliders.length ? round(Math.min(...sliders)) : null,
    chips,
    sideways,
    problems,
  }
}

/**
 * The same checks over a whole page (or any element), for finding the same defect
 * somewhere other than a filter panel. Expect noise: a strip that scrolls sideways
 * by design shows up as `cut`.
 */
export function textAudit(root = document.querySelector('main') ?? document.body) {
  const { problems } = auditPanel({ name: location.pathname, root })
  const pageSideways = document.documentElement.scrollWidth > window.innerWidth
  if (pageSideways) problems.push({ kind: 'sideways', element: 'page', px: document.documentElement.scrollWidth - window.innerWidth })
  return { viewport: window.innerWidth, lang: document.documentElement.lang, pageSideways, problems, ok: problems.length === 0 }
}

export function filterLabelAudit() {
  const panels = filterPanels().map(auditPanel)
  const problems = panels.flatMap((p) => p.problems)
  const pageSideways = document.documentElement.scrollWidth > window.innerWidth
  if (pageSideways) problems.push({ kind: 'sideways', element: 'page', px: document.documentElement.scrollWidth - window.innerWidth })
  return {
    viewport: window.innerWidth,
    lang: document.documentElement.lang,
    pageSideways,
    panels: panels.map(({ problems: _problems, ...rest }) => rest),
    problems,
    ok: problems.length === 0,
  }
}
