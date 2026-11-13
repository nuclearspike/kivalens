/**
 * Bounded public product documentation. No catalog, lender, browser or support
 * report data is read here. Keep these summaries aligned with About and the
 * Lite product README; they make no release or repayment guarantees.
 */
const origin = 'https://www.kivalens.org'
export const discoveryDocuments = new Map([
  ['/index.md', `# KivaLens

> An independent, free tool for finding and comparing loans on Kiva.org.

Canonical page: ${origin}/search

Search by country, sector, repayment speed and field-partner criteria. Inspect a borrower's story and repayment schedule, prepare a basket, and continue to Kiva for checkout. KivaLens is not operated by Kiva and does not process payments or guarantee repayment.

- [Getting started](${origin}/about.md)
- [Advanced features](${origin}/about/advanced.md)
- [Field partners](${origin}/partners.md)
- [KivaLens Lite](${origin}/lite.md): a separate desktop app, not another name for this website.
- [Privacy](${origin}/privacy)
- [Source code](https://github.com/nuclearspike/kivalens)

Kiva is the authority for current loan availability, account information and checkout. Search results, borrower stories and personal lending state are not copied into these static documents.
`],
  ['/about.md', `# Getting started with KivaLens

Canonical page: ${origin}/about

KivaLens is a free, independent tool for finding loans on Kiva.org.

1. Open [Search](${origin}/search) and narrow the loans using the criteria.
2. Select a loan to read the borrower's story and repayment details.
3. Add loans to the basket, then continue to Kiva to complete checkout.

A Kiva lender ID enables portfolio-based features; ordinary searching works without one. Saved Searches preserves useful filters in the browser. KivaLens includes ready-made searches, and [Advanced](${origin}/about/advanced) explains more controls.

For a KivaLens question or bug, use Send Feedback on the site; follow replies under My Reports. Account, payment and loan questions belong to [Kiva's Help Center](https://www.kiva.org/help). The maintainer's code is credited to [@nuclearspike](https://github.com/nuclearspike).
`],
  ['/about/advanced.md', `# KivaLens advanced features

Canonical page: ${origin}/about/advanced

- Search and sort using repayment information and borrower and field-partner criteria.
- Multi-value criteria use Any, All or None to include or exclude selections.
- Portfolio balancing uses the lender's Kiva portfolio; it needs a Kiva lender ID.
- [Partners](${origin}/partners) includes active, closed and paused field partners, with filters and links to their fundraising loans.
- RSS feeds follow selected search criteria. Their results change as Kiva's fundraising catalog changes.
- Supplemental A+ Team research is distinct from Kiva's own data.

Kiva's information and current loan status take precedence over cached results. Lending carries risk; rankings, filters and repayment schedules are not guarantees. Checkout happens on Kiva.

For help use Send Feedback on [About](${origin}/about/advanced), then My Reports.
`],
  ['/partners.md', `# KivaLens field partners

Canonical page: ${origin}/partners

Browse and compare Kiva field partners, including active, closed and paused partners. The page offers country, risk, delinquency and other criteria. A partner's page links to that partner's fundraising loans.

Partner information changes. Read the live page and Kiva's source information for current facts. Supplemental research is identified separately; no static rating or current loan count is asserted here.

- [Open Partners](${origin}/partners)
- [Read about the features](${origin}/about/advanced.md)
`],
  ['/lite.md', `# KivaLens Lite

> A separate desktop app focused on searching and comparing Kiva loans.

KivaLens Lite loads the fundraising catalog, narrows and sorts it as criteria change, shows borrower stories, photos and repayment information, and opens the selected loan on Kiva. Expert Mode continues to the [full KivaLens website](${origin}/search).

Lite and the website are distinct products. This document does not announce a release, verified store listing or downloadable build. It supplies no app-control endpoint.

Loan search, details and images require network requests to KivaLens and Kiva. Feedback and My Reports open in the browser. The app's Privacy button opens its localized app-specific notice; the website's [privacy policy](${origin}/privacy) describes the website.

For current product information use the [publisher](https://humansareuseful.ai/en/).
`],
])
export const markdownForPage = new Map([
  ['/', '/index.md'], ['/search', '/index.md'], ['/about', '/about.md'],
  ['/about/advanced', '/about/advanced.md'], ['/partners', '/partners.md'],
])
const index = `# KivaLens

> Public documentation for the independent Kiva loan-search website and the separate KivaLens Lite desktop app.

Kiva is the authority for current loans and checkout. These documents contain product information, not live loan data, private lender state or app control. The publisher provides a read-only public-documentation MCP; see its guide below. It offers no lending actions or app control.

## Documentation
${[...discoveryDocuments].map(([path, body]) => `- [${body.split('\n')[0].slice(2)}](${origin}${path})`).join('\n')}

## Optional
- [Publisher's public-documentation MCP](https://humansareuseful.ai/mcp.md): connection details and scope.
- [Full documentation](${origin}/llms-full.txt): concatenated public summaries.
- [Website privacy](${origin}/privacy)
- [Sitemap](${origin}/sitemap.xml)
`
/** Null means this route belongs to the application. Unknown Markdown is 404. */
export function handleAiDiscovery(request) {
  const { pathname } = new URL(request.url)
  const known = discoveryDocuments.has(pathname) || ['/llms.txt', '/llms-full.txt', '/llm.txt'].includes(pathname)
  const reserved = known || pathname.endsWith('.md') || pathname === '/mcp' || pathname.startsWith('/mcp/') || pathname === '/.well-known/mcp.json'
  if (!reserved) return null
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }
  if (!known) return new Response(request.method === 'HEAD' ? null : 'Not found\n', { status: 404, headers })
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed\n', { status: 405, headers: { ...headers, Allow: 'GET, HEAD' } })
  if (pathname === '/llm.txt') return new Response(null, { status: 308, headers: { Location: '/llms.txt' } })
  const markdown = discoveryDocuments.get(pathname)
  const body = markdown ?? (pathname === '/llms.txt' ? index : [...discoveryDocuments.values()].join('\n---\n\n'))
  const canonical = markdown ? [...markdownForPage].find(([, md]) => md === pathname)?.[0] : null
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      ...headers, 'Content-Type': markdown ? 'text/markdown; charset=utf-8' : headers['Content-Type'],
      'Cache-Control': 'public, max-age=3600',
      Link: `<${origin}/llms.txt>; rel="describedby"; type="text/plain"${canonical ? `, <${origin}${canonical === '/' ? '/search' : canonical}>; rel="canonical"` : ''}`,
    },
  })
}
