import { useLayoutEffect, useMemo, useRef } from 'react'
import type { CSSProperties } from 'react'
import ReactSelect, { components as RSComponents } from 'react-select'
import type { GroupBase, Props, OptionProps, MenuListProps, MultiValueGenericProps, SingleValueProps, SelectInstance } from 'react-select'
import { useI18n } from '../i18n'

type SortMode = 'abc' | 'count'

interface KLDistProps {
  /** option VALUE -> count; when present, draws an in-list distribution bar +
   *  count behind each option and shows an ABC/Count sort toggle. Keyed by value,
   *  not label: a label changes with the language, a value does not. */
  distribution?: Record<string, number>
  /** The search's result caps the counts apply ("Limit to 1 per Country"); said under the sort toggle. */
  distributionNote?: string | null
  /** Optional second line below an option's count bar, keyed by value. */
  optionNotes?: Record<string, string>
  showZeroCounts?: boolean
  sortMode?: SortMode
  onSortMode?: (mode: SortMode) => void
}

const labelOf = (o: unknown): string => String((o as { label?: unknown })?.label ?? '')
const valueOf = (o: unknown): unknown => (o as { value?: unknown })?.value
const keyOf = (o: unknown): string => String(valueOf(o) ?? '')
const LIFTS_FILTER = new Set<unknown>(['', 'both'])

// Extra props smuggled through react-select's `selectProps` so the custom
// components below can stay MODULE-LEVEL (stable identity). Recreating custom
// components per-render makes react-select REMOUNT the whole menu; under the
// app's frequent re-renders that remount lands between a click's mousedown and
// mouseup and swallows the selection. Stable identities reconcile like the
// default Option/MenuList, so clicks always register.
interface KLDistExtra {
  klDistribution?: Record<string, number>
  klNote?: string | null
  klOptionNotes?: Record<string, string>
  klShowZeroCounts?: boolean
  klMaxCount?: number
  klSortMode: SortMode
  klOnSortMode?: (mode: SortMode) => void
}

type AnyOption = OptionProps<unknown, boolean, GroupBase<unknown>>
type AnyMenuList = MenuListProps<unknown, boolean, GroupBase<unknown>>
type AnyChipLabel = MultiValueGenericProps<unknown, boolean, GroupBase<unknown>>
type AnySingleValue = SingleValueProps<unknown, boolean, GroupBase<unknown>>

// A chosen value is shortened with an ellipsis when its dropdown is narrower than
// its name (a long name, a narrow column, a long translation). Its hover gives the
// whole name, on the chips of a multi-select and on a single select's value alike.
function ChipLabel(props: AnyChipLabel) {
  // react-select spreads innerProps onto the chip's own element, though it types them as a class name only.
  const innerProps = { ...props.innerProps, title: labelOf(props.data) } as AnyChipLabel['innerProps']
  return <RSComponents.MultiValueLabel {...props} innerProps={innerProps} />
}

function ChosenValue(props: AnySingleValue) {
  return <RSComponents.SingleValue {...props} innerProps={{ ...props.innerProps, title: labelOf(props.data) }} />
}

function DistOption(op: AnyOption) {
  const sp = op.selectProps as unknown as KLDistExtra
  const key = keyOf(op.data)
  const count = sp.klDistribution?.[key] ?? 0
  const note = sp.klOptionNotes?.[key]
  const max = sp.klMaxCount ?? 0
  const pct = max > 0 ? Math.min((count / max) * 100, 100) : 0
  // Bar = background gradient (no overlapping element); pointer-events:none on the
  // whole content layer so every pixel of the row falls through to react-select's
  // own Option click handler.
  return (
    <RSComponents.Option {...op}>
      <span
        className="kl-opt-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          minHeight: 18,
          pointerEvents: 'none',
          '--kl-opt-bar-pct': `${pct}%`,
        } as CSSProperties}
      >
        <span style={{ flex: 1 }}>{op.children}</span>
        {(count > 0 || sp.klShowZeroCounts) && <span className="kl-opt-count" style={{ marginLeft: 8 }}>{count}</span>}
      </span>
      {note && <span className="kl-opt-detail">{note}</span>}
    </RSComponents.Option>
  )
}

function DistMenuList(ml: AnyMenuList) {
  const { t } = useI18n()
  const sp = ml.selectProps as unknown as KLDistExtra
  const sortMode = sp.klSortMode
  const onSortMode = sp.klOnSortMode
  // Fire on mousedown (preventDefault keeps the menu open): inside an open menu the
  // click event is unreliable across re-renders.
  const tab = (mode: SortMode, text: string) => (
    <button
      type="button"
      aria-pressed={sortMode === mode}
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onSortMode?.(mode)
      }}
      style={{
        flex: 1,
        border: 'none',
        borderRadius: 4,
        background: sortMode === mode ? 'var(--kl-green)' : 'transparent',
        color: sortMode === mode ? 'var(--kl-on-accent)' : 'var(--kl-green-text)',
        fontWeight: 600,
        fontSize: 'inherit',
        padding: '8px',
        minHeight: 44,
        minWidth: 44,
        overflowWrap: 'anywhere',
        cursor: 'pointer',
        lineHeight: 1.2,
      }}
    >
      {text}
    </button>
  )
  return (
    <RSComponents.MenuList {...ml}>
      {/* The toggle, and the note of what the counts apply, stay in view while the options scroll. */}
      <div
        onMouseDown={(e) => e.preventDefault()}
        style={{ padding: '2px 4px 6px', position: 'sticky', top: 0, background: 'var(--kl-surface-raised)', zIndex: 2, borderBottom: '1px solid var(--kl-line)' }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          {tab('abc', t('sort_abc'))}
          {tab('count', t('sort_count'))}
        </div>
        {sp.klNote && <div className="kl-opt-note">{t('counts_apply_caps', { caps: sp.klNote })}</div>}
      </div>
      {ml.children}
    </RSComponents.MenuList>
  )
}

// Stable module-level identity — react-select reconciles these like its own defaults.
const VALUE_COMPONENTS = { MultiValueLabel: ChipLabel, SingleValue: ChosenValue }
const DIST_COMPONENTS = { ...VALUE_COMPONENTS, Option: DistOption, MenuList: DistMenuList }

/**
 * react-select with a stable class prefix so main.scss can restyle it. When
 * `distribution` is passed it also draws the per-option count graph INTO the
 * dropdown (light-green background bar + count behind each row) with a sticky
 * ABC/Count sort toggle — replacing the old side popup.
 */
export default function KLSelect<
  Option,
  IsMulti extends boolean = false,
  Group extends GroupBase<Option> = GroupBase<Option>,
>(props: Props<Option, IsMulti, Group> & KLDistProps) {
  const { distribution, distributionNote, optionNotes, showZeroCounts, sortMode = 'count', onSortMode, options, components, ...rest } = props
  const hasDist = !!distribution && Array.isArray(options)
  const select = useRef<SelectInstance<Option, IsMulti, Group>>(null)

  // react-select follows the previously focused option across a reorder. Start
  // at the top when counts first appear or the lender changes sort, but leave
  // ordinary typing and background count updates alone.
  useLayoutEffect(() => {
    const current = select.current
    if (!hasDist || !current?.props.menuIsOpen) return
    if (current.menuListRef) current.menuListRef.scrollTop = 0
    current.focusOption('first')
  }, [hasDist, sortMode])

  const maxCount = useMemo(() => {
    if (!distribution) return 0
    return Object.values(distribution).reduce((m, v) => (v > m ? v : m), 0)
  }, [distribution])

  // Sort by the chosen mode (count desc then A–Z; or A–Z). react-select preserves
  // this order when it filters on typed text.
  const sortedOptions = useMemo(() => {
    if (!hasDist) return options
    const dist = distribution as Record<string, number>
    return [...(options as Option[])].sort((a, b) => {
      // The option that lifts the filter ("Show all", or "Both" for MFI or Direct)
      // leads in either ordering: it is the way out, not one of the values compared.
      const lift = Number(LIFTS_FILTER.has(valueOf(b))) - Number(LIFTS_FILTER.has(valueOf(a)))
      if (lift !== 0) return lift
      if (sortMode === 'count') {
        const d = (dist[keyOf(b)] ?? 0) - (dist[keyOf(a)] ?? 0)
        if (d !== 0) return d
      }
      return labelOf(a).localeCompare(labelOf(b))
    })
  }, [hasDist, options, distribution, sortMode])

  if (!hasDist) {
    const plainProps = {
      classNamePrefix: 'Select',
      options,
      components: components ? { ...VALUE_COMPONENTS, ...components } : VALUE_COMPONENTS,
      ...rest,
    } as unknown as Props<Option, IsMulti, Group>
    return <ReactSelect {...plainProps} />
  }

  // components is undefined for the criteria selects, so this is the stable
  // DIST_COMPONENTS constant (stable Option/MenuList refs either way). Per-instance
  // data rides through selectProps (kl* props) instead of through new closures.
  const mergedComponents = components ? { ...VALUE_COMPONENTS, ...components, Option: DistOption, MenuList: DistMenuList } : DIST_COMPONENTS
  const allProps = {
    classNamePrefix: 'Select',
    options: sortedOptions,
    components: mergedComponents,
    klDistribution: distribution,
    klNote: distributionNote,
    klOptionNotes: optionNotes,
    klShowZeroCounts: showZeroCounts,
    klMaxCount: maxCount,
    klSortMode: sortMode,
    klOnSortMode: onSortMode,
    ...rest,
  } as unknown as Props<Option, IsMulti, Group>
  return <ReactSelect {...allProps} ref={select} />
}
