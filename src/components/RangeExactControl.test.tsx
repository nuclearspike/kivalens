// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useCriteriaStore } from '../stores/criteriaStore'
import { Criteria } from './Criteria'
import { RangeExactControl, SliderRow } from './CriteriaTabs'
import { RangeRow } from './Partners'

// The min/max modal used to open pinned near the top of the viewport instead
// of centered, and the standalone Partners page's own range filters had no
// button to open it at all — both were reported by Paul directly. This file
// covers the shared control both surfaces now render through, so a future
// regression on either surface is caught here, in one place.

describe('RangeExactControl', () => {
  afterEach(cleanup)

  it('opens in the shared modal dialog, which every modal centers through', () => {
    // Centering is a property of the shared .modal-dialog class, not of this control
    // (src/styles/modalCentering.test.ts guards the rule; jsdom does no layout, and the
    // geometry is checked in a real browser). This proves the control renders through it.
    render(
      <RangeExactControl label="Percent Female" min={0} max={100} minVal={null} maxVal={null} onChange={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))

    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('.modal-dialog > .modal-content')).toBeInTheDocument()
  })

  it.each([0, 1])('activates only the clicked field %i, ready for input, and waits for Apply', index => {
    const onChange = vi.fn()
    render(<RangeExactControl label="Profit" min={-100} max={100} step={0.1}
      minVal={null} maxVal={null} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))
    const fields = screen.getAllByRole('spinbutton')
    const checks = screen.getAllByRole('checkbox', { name: 'not set' })
    fireEvent.click(fields[index])
    expect(checks[index]).not.toBeChecked()
    expect(fields[index]).toHaveFocus()
    expect(fields[index]).toHaveValue(index === 0 ? -100 : 100)
    expect(checks[1 - index]).toBeChecked()
    expect(fields[1 - index]).toHaveValue(null)
    fireEvent.change(fields[index], { target: { value: '3.5' } })
    fireEvent.click(checks[index])
    expect(fields[index]).toHaveValue(null)
    fireEvent.click(fields[index])
    expect(fields[index]).toHaveValue(3.5)
    expect(fields[index]).toHaveFocus()
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(index === 0 ? 3.5 : null, index === 1 ? 3.5 : null)
  })

  it('accepts keyboard input and leaves an empty field unset on Apply', () => {
    const onChange = vi.fn()
    render(<RangeExactControl label="Profit" min={-100} max={100} minVal={null} maxVal={null} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))
    const min = screen.getAllByRole('spinbutton')[0]
    const unset = screen.getAllByRole('checkbox')[0]
    min.focus()
    expect(unset).toBeChecked()
    fireEvent.change(min, { target: { value: '7' } })
    expect(unset).not.toBeChecked()
    fireEvent.change(min, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null, null)
  })

  it('shows the current bounds and commits typed values on Apply', () => {
    const onChange = vi.fn()
    render(
      <RangeExactControl label="Percent Female" min={0} max={100} minVal={25} maxVal={75} onChange={onChange} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))

    const minInput = screen.getByDisplayValue('25')
    const maxInput = screen.getByDisplayValue('75')
    fireEvent.change(minInput, { target: { value: '30' } })
    fireEvent.change(maxInput, { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onChange).toHaveBeenCalledWith(30, 80)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('checking "not set" drops that bound to null instead of a number', () => {
    const onChange = vi.fn()
    render(
      <RangeExactControl label="Percent Female" min={0} max={100} minVal={25} maxVal={75} onChange={onChange} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))

    fireEvent.click(screen.getAllByRole('checkbox', { name: 'not set' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onChange).toHaveBeenCalledWith(null, 75)
  })

  it('Cancel discards edits without calling onChange', () => {
    const onChange = vi.fn()
    render(
      <RangeExactControl label="Percent Female" min={0} max={100} minVal={25} maxVal={75} onChange={onChange} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))
    fireEvent.change(screen.getByDisplayValue('25'), { target: { value: '99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the help text in the modal body when provided', () => {
    render(
      <RangeExactControl
        label="Percent Female"
        helpText="What percentage of the borrowers are female."
        min={0}
        max={100}
        minVal={null}
        maxVal={null}
        onChange={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))
    expect(screen.getByText('What percentage of the borrowers are female.')).toBeInTheDocument()
  })
})

describe('SliderRow (Search > criteria tabs)', () => {
  afterEach(cleanup)

  it('still renders the exact-value button next to its slider after the RangeExactControl extraction', () => {
    render(
      <SliderRow
        config={{ min: 0, max: 100, label: 'Percent Female' }}
        minVal={null}
        maxVal={null}
        onChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: /set exact percent female minimum and maximum/i })).toBeInTheDocument()
  })
})

describe('range handle edits', () => {
  afterEach(cleanup)

  it.each([
    { surface: 'Search', minVal: null, maxVal: 90, handle: 0, keyCode: 39, expected: [20, 90] },
    { surface: 'Search', minVal: 18, maxVal: null, handle: 1, keyCode: 37, expected: [18, 89] },
    { surface: 'Partners', minVal: null, maxVal: 22, handle: 0, keyCode: 39, expected: [0.25, 22] },
    { surface: 'Partners', minVal: 1.3, maxVal: null, handle: 1, keyCode: 37, expected: [1.3, 19.75] },
  ])('preserves the other bound on $surface with limits $minVal and $maxVal', ({ surface, minVal, maxVal, handle, keyCode, expected }) => {
    const onChange = vi.fn()
    const totalFor = vi.fn(() => 12)
    const props = { minVal, maxVal, onChange, totalFor }
    render(surface === 'Search'
      ? <SliderRow config={{ min: 19, max: 90, label: 'age_mentioned' }} {...props} />
      : <RangeRow min={0} max={20} step={0.25} label="years_kiva" {...props} />)
    fireEvent.keyDown(screen.getAllByRole('slider')[handle], { keyCode })
    expect(onChange).toHaveBeenCalledExactlyOnceWith(...expected)
    expect(totalFor).toHaveBeenCalledExactlyOnceWith(...expected)
  })
})

describe('saving range limits', () => {
  const searchName = 'Typed age'
  const store = useCriteriaStore.getState
  const initial = store()

  afterEach(() => {
    cleanup()
    useCriteriaStore.setState({
      lastKnown: initial.lastKnown,
      lastSwitch: initial.lastSwitch,
      savedSearches: initial.savedSearches,
    })
    vi.useRealTimers()
  })

  it('re-saves the current limits before the result filter runs', () => {
    vi.useFakeTimers()
    store().startFresh({ loan: { age_min: 40, age_max: 70 }, partner: {}, portfolio: {} })
    store().saveSearch(searchName)
    const { container } = render(<MemoryRouter><Criteria /></MemoryRouter>)
    const row = within(container.querySelector<HTMLElement>('[data-aikl="crit-age"]')!)

    fireEvent.keyDown(row.getAllByRole('slider')[0], { keyCode: 39 })
    expect(row.getByText('41 – 70')).toBeInTheDocument()
    expect(store().getLastCriteria().loan.age_min).toBe(40)

    fireEvent.click(screen.getByRole('button', { name: /Typed age/ }))
    fireEvent.click(screen.getByText(/Re-save.*Typed age/i))
    expect(store().getSavedSearch(searchName)?.loan).toMatchObject({ age_min: 41, age_max: 70 })

    act(() => store().startFresh())
    expect(container.querySelector('[data-aikl="crit-age"]')).toBeNull()
    act(() => store().loadSearch(searchName))
    // Simple remounts this row when its saved range becomes active again.
    expect(within(container.querySelector<HTMLElement>('[data-aikl="crit-age"]')!).getByText('41 – 70')).toBeInTheDocument()
  })

  it('restores a typed 90 and an open Max when the scale grows from 90 to 100', () => {
    function SavedAgeRange({ max }: { max: number }) {
      const criteria = useCriteriaStore((s) => s.lastKnown)
      return <SliderRow
        config={{ min: 19, max, label: 'age_mentioned' }}
        minVal={criteria.loan.age_min}
        maxVal={criteria.loan.age_max}
        onChange={(minBound, maxBound) => store().setCriteria({
          ...criteria, loan: { ...criteria.loan, age_min: minBound, age_max: maxBound },
        })}
      />
    }

    store().startFresh()
    const { rerender } = render(<SavedAgeRange max={90} />)
    fireEvent.click(screen.getByRole('button', { name: /set exact/i }))
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'not set' })[1])
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    fireEvent.keyDown(screen.getAllByRole('slider')[0], { keyCode: 39 })
    act(() => store().saveSearch(searchName))
    expect(store().getSavedSearch(searchName)?.loan.age_max).toBe(90)

    act(() => store().startFresh())
    fireEvent.keyDown(screen.getAllByRole('slider')[1], { keyCode: 37 })
    fireEvent.keyDown(screen.getAllByRole('slider')[1], { keyCode: 35 }) // End
    act(() => store().saveSearch('Any age'))
    expect(store().getSavedSearch('Any age')?.loan).not.toHaveProperty('age_max')

    rerender(<SavedAgeRange max={100} />)
    act(() => store().loadSearch(searchName))
    expect(screen.getAllByRole('slider')[1]).toHaveAttribute('aria-valuenow', '90')
    expect(screen.getByText('20 – 90')).toBeInTheDocument()
    act(() => store().loadSearch('Any age'))
    expect(screen.getAllByRole('slider')[1]).toHaveAttribute('aria-valuenow', '100')
    expect(screen.getByText('Min – Max')).toBeInTheDocument()
  })
})
