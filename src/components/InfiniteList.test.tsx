// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import InfiniteList from './InfiniteList'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps a visible loan when switching layouts or narrowing a virtual grid and reaches the final odd item', () => {
  let measure: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback }
    observe() {}
    disconnect() {}
  })
  let width = 328
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  const items = Array.from({ length: 2001 }, (_, i) => i)
  const list = (grid: boolean) => <InfiniteList items={items} renderItem={i => <span>{i}</span>}
    itemHeight={grid ? 'square' : 82} columns={grid ? 2 : 1} gap={grid ? 8 : 0} />
  const { container, rerender, getByText } = render(list(false))
  const scroller = container.firstElementChild!
  fireEvent.scroll(scroller, { target: { scrollTop: 82 * 501 } })
  rerender(list(true))
  expect(scroller.scrollTop).toBe(250 * 168)
  expect(getByText('501').parentElement!.style.left).toBe('168px')
  expect(container.querySelectorAll('span').length).toBeLessThan(40)
  width = 220
  act(() => measure())
  expect(scroller.scrollTop).toBe(500 * 228)
  expect(getByText('500').parentElement!.style.left).toBe('0px')
  width = 328
  act(() => measure())
  expect(scroller.firstElementChild!.getAttribute('style')).toContain('height: 168160px')
  fireEvent.scroll(scroller, { target: { scrollTop: 168160 - 500 } })
  expect(getByText('2000').parentElement!.style.top).toBe('168000px')
})
