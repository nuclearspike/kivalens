import { useI18n } from '../i18n'
import { lineText, type CriteriaLine } from '../lib/describeCriteria'

/**
 * The sections a summary of a search is shown in, in the order the criteria tabs
 * come (a feed's own settings first, where a feed has them). A line belongs to
 * the section its id starts with.
 */
const SUMMARY_GROUPS: ReadonlyArray<{ prefix: string; title: string }> = [
  { prefix: 'feed.', title: 'rss_feed' },
  { prefix: 'loan.', title: 'borrower' },
  { prefix: 'partner.', title: 'partner_2' },
  { prefix: 'portfolio.', title: 'portfolio_2' },
]

/**
 * A search in words, a section per criteria tab and a line per setting: the
 * Saved tab's Criteria Summary and the RSS tab's settings. Lines come from
 * describeCriteria (and describeFeed), so every surface says a setting the same way.
 */
export function CriteriaSummary({ lines }: { lines: CriteriaLine[] }) {
  const { t } = useI18n()
  const groups = SUMMARY_GROUPS.map((g) => ({ ...g, lines: lines.filter((l) => l.id.startsWith(g.prefix)) })).filter(
    (g) => g.lines.length > 0,
  )
  return (
    <div className="kl-criteria-summary">
      {groups.map((group) => (
        <section key={group.prefix}>
          <h5 className="kl-criteria-summary-title">{t(group.title)}</h5>
          <ul className="kl-criteria-summary-lines">
            {group.lines.map((line) => (
              <li key={line.id}>{lineText(line)}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
