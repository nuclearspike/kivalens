import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useI18n } from '../i18n'
import { showMatches, type MatchGroup, type SavedMatches, type SavedSearchResults } from '../lib/savedMatches'

export function MatchCounts({ names, matches, onSelect }: {
  names: string[]
  matches: SavedSearchResults
  onSelect: (name: string) => void
}) {
  const { t, number, locale } = useI18n()
  const navigate = useNavigate()
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<keyof SavedMatches | 'name'>('newly_qualified')
  const { totals, counts } = matches
  const value = (name: string, group: keyof SavedMatches) =>
    group === 'total' ? totals.get(name) : counts?.get(name)?.[group]?.length
  const visible = names.filter(n => t(n).toLocaleLowerCase(locale).includes(filter.toLocaleLowerCase(locale)))
    .sort((a, b) => sort === 'name' ? t(a).localeCompare(t(b), locale) : (value(b, sort) ?? -1) - (value(a, sort) ?? -1))
  function open(name: string, group?: MatchGroup) {
    showMatches(name, group, group ? counts?.get(name)?.[group] ?? [] : undefined)
    navigate('/search')
  }
  const groups = ['total', 'new_posts', 'newly_qualified'] as const
  return (
    <section className="kl-saved-matches">
      <h3>{t('home_new_title')}</h3>
      <p>{t('newly_qualified_hint')}</p>
      <div className="kl-find-search">
        <input type="search" className="form-control" aria-label={t('saved_searches')} placeholder={t('saved_searches')}
          value={filter} onChange={e => setFilter(e.target.value)} />
        <button type="button" className="btn btn-default" disabled={!filter && sort === 'newly_qualified'}
          onClick={() => { setFilter(''); setSort('newly_qualified') }}>{t('reset')}</button>
      </div>
      <div className="kl-decision-scroll">
        <table className="kl-decision-table">
          <thead><tr>
            {(['name', ...groups] as const).map(key => <th key={key} scope="col"
              aria-sort={sort === key ? key === 'name' ? 'ascending' : 'descending' : undefined}>
              <button type="button" className="kl-link-button" disabled={sort === key} onClick={() => setSort(key)}>
                {t(key)} {key === sort && (key === 'name' ? '↑' : '↓')}
              </button>
            </th>)}
          </tr></thead>
          <tbody>{visible.map(name => (
            <tr key={name}>
              <th scope="row"><button type="button" className="kl-link-button" onClick={() => onSelect(name)}>{t(name)}</button></th>
              {groups.map(group => {
                const count = value(name, group)
                return <td key={group}>
                  {count ? <button type="button" className="kl-link-button"
                    aria-label={[t(name), t(group), number(count)].join(' · ')}
                    onClick={() => open(name, group === 'total' ? undefined : group)}>{number(count)}</button>
                    : count === 0 ? number(0) : count === null || counts?.has(name) ? '—' : '…'}
                </td>
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {counts && names.some(n => !counts.get(n)?.newly_qualified) && <p>{t('match_baseline')}</p>}
    </section>
  )
}
