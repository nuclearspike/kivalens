import { useRef, useLayoutEffect, useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { listGrid } from '../lib/listGrid'

interface InfiniteListProps<T> {
  items: T[]
  renderItem: (item: T, index: number) => ReactNode
  itemHeight: number | 'square'
  columns?: 1 | 2
  gap?: number
  /**
   * Fixed pixel height for the scroll container. Omit it to let CSS size the
   * list (e.g. flex-fill inside a capped column) — a hard-coded height makes the
   * list taller than the viewport on short windows.
   */
  height?: number
  className?: string
  onLoadMore?: () => void
  hasMore?: boolean
}

/**
 * Virtualized infinite-scroll list.
 * Only renders visible items plus a small buffer, using CSS transforms
 * for efficient positioning. An IntersectionObserver triggers onLoadMore
 * when the sentinel at the bottom enters the viewport.
 */
export default function InfiniteList<T>({
  items,
  renderItem,
  itemHeight: requestedHeight,
  columns: requestedColumns = 1,
  gap = 0,
  height,
  className,
  onLoadMore,
  hasMore = false,
}: InfiniteListProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const [width, setWidth] = useState(0)
  const { columns, cell, itemHeight, stride } = listGrid(width, requestedColumns, requestedHeight, gap)
  const previous = useRef({ columns, stride })

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      setContainerHeight(el.clientHeight)
      setWidth(el.clientWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Keep the first visible loan in view when the layout or column width changes.
  useLayoutEffect(() => {
    const el = containerRef.current
    const old = previous.current
    previous.current = { columns, stride }
    if (!el || (old.columns === columns && old.stride === stride)) return
    const first = Math.floor(scrollTop / old.stride) * old.columns
    el.scrollTop = Math.ceil(Math.floor(first / columns) * stride)
    setScrollTop(el.scrollTop)
  }, [columns, stride, scrollTop])

  // IntersectionObserver for "load more" sentinel
  useEffect(() => {
    if (!hasMore || !onLoadMore || !sentinelRef.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore()
      },
      { root: containerRef.current, rootMargin: '200px' },
    )
    observer.observe(sentinelRef.current)
    return () => observer.disconnect()
  }, [hasMore, onLoadMore])

  const handleScroll = useCallback(() => {
    if (containerRef.current) {
      setScrollTop(containerRef.current.scrollTop)
    }
  }, [])

  const BUFFER = 4
  const totalHeight = Math.max(0, Math.ceil(items.length / columns) * stride - gap)
  const startIndex = Math.max(0, Math.floor(scrollTop / stride) - BUFFER) * columns
  const visibleCount = (Math.ceil(containerHeight / stride) + 2 * BUFFER) * columns
  const endIndex = Math.min(items.length, startIndex + visibleCount)

  const visibleItems: ReactNode[] = []
  for (let i = startIndex; i < endIndex; i++) {
    const item = items[i]
    if (item === undefined) continue
    visibleItems.push(
      <div
        key={i}
        style={{
          position: 'absolute',
          top: Math.floor(i / columns) * stride,
          left: (i % columns) * (cell + gap),
          width: columns === 1 ? '100%' : cell,
          height: itemHeight,
        }}
      >
        {renderItem(item, i)}
      </div>,
    )
  }

  return (
    <div
      ref={containerRef}
      className={className}
      onScroll={handleScroll}
      style={{ overflow: 'auto', position: 'relative', ...(height != null ? { height } : null) }}
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        {visibleItems}
      </div>
      {hasMore && <div ref={sentinelRef} style={{ height: 1 }} />}
    </div>
  )
}
