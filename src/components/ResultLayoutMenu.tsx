import { useEffect, useId, useState } from 'react'
import { useI18n } from '../i18n'
import type { NamedLayout } from '../lib/resultLayout'
import { Dropdown } from '../ui'
import { ITEM_SELECTOR, moveFocus } from '../ui/menuFocus'

interface Props {
  layouts: NamedLayout[]
  active?: string
  onSelect: (name: string) => void
  onNew: () => void
  onDelete: (name: string) => void
}

export default function ResultLayoutMenu({ layouts, active, onSelect, onNew, onDelete }: Props) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const label = t('result_saved')

  useEffect(() => {
    if (!open) return
    const menu = document.getElementById(menuId)
    const current = menu?.querySelector<HTMLElement>('[aria-checked="true"]')
    ;(current ?? menu?.querySelector<HTMLElement>(ITEM_SELECTOR))?.focus()
  }, [open, menuId])

  return <Dropdown align="end" onToggle={setOpen}>
    <Dropdown.Toggle aria-label={label} title={label} aria-haspopup="menu"
      aria-controls={open ? menuId : undefined}
      onKeyDown={e => {
        if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          e.preventDefault()
          e.currentTarget.click()
        }
      }}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 8 5 5 5-5" /></svg>
    </Dropdown.Toggle>
    <Dropdown.Menu id={menuId} role="menu" aria-label={label} className="kl-result-menu" fitViewport
      onKeyDown={e => { if (moveFocus(e.currentTarget, e.key)) e.preventDefault() }}>
      {!!layouts.length && <>
        <Dropdown.Header role="presentation">{label}</Dropdown.Header>
        {layouts.map(({ name }) =>
          <Dropdown.Item key={name} role="menuitemradio" aria-checked={name === active}
            onClick={() => onSelect(name)}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {name === active && <path d="m3 10 5 5 9-10" />}
            </svg>
            <bdi>{name}</bdi>
          </Dropdown.Item>)}
        <Dropdown.Divider />
      </>}
      <Dropdown.Item role="menuitem" aria-haspopup="dialog" onClick={onNew}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round"><path d="M10 3v14M3 10h14" /></svg>
        {t('result_new')}
      </Dropdown.Item>
      {active && <Dropdown.Item role="menuitem" className="kl-delete-layout" aria-haspopup="dialog"
        onClick={() => onDelete(active)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 5h14M7 5V2h6v3M5 5l1 13h8l1-13M8 8v7m4-7v7" />
        </svg>
        <span>{t('delete_name', { name: active })}</span>
      </Dropdown.Item>}
    </Dropdown.Menu>
  </Dropdown>
}
