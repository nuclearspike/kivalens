// Use the list's measured inner width, including any space taken by a scrollbar.
export function listGrid(width: number, requested: 1 | 2, height: number | 'square', gap: number) {
  const columns = requested === 2 && width >= 2 * 124 + gap ? 2 : 1
  const cell = (width - gap * (columns - 1)) / columns
  const itemHeight = height === 'square' ? Math.max(1, cell) : height
  return { columns, cell, itemHeight, stride: itemHeight + gap }
}
