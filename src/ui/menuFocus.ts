export const ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitem"]'

// Arrow keys move between items, Home/End jump, Enter/Space choose (the
// items are buttons, so activation is native). Esc and Tab close the menu and
// return focus to the toggle (handled by Dropdown).
export function moveFocus(menu: HTMLElement, key: string): boolean {
  const items = Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR))
  if (items.length === 0) return false
  const current = items.indexOf(document.activeElement as HTMLElement)
  let next: number
  if (key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
  else if (key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1
  else if (key === 'Home') next = 0
  else if (key === 'End') next = items.length - 1
  else return false
  items[next].focus()
  return true
}
