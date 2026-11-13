import { discoveryHead, SITE_ORIGIN, type PageMeta } from '../../server/pageMeta.mjs'

// Client navigation must not leave the previous page's Markdown/schema in head.
export function syncDiscoveryHead(meta: PageMeta, document: Document, pathname?: string) {
  const { markdown, schema } = discoveryHead(meta, pathname)
  for (const [rel, type, href] of [
    ['describedby', 'text/plain', SITE_ORIGIN + '/llms.txt'],
    ['alternate', 'text/markdown', markdown],
  ]) {
    let link = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"][type="${type}"]`)
    if (!href) { link?.remove(); continue }
    if (!link) {
      link = document.createElement('link')
      link.rel = rel!
      link.type = type!
      document.head.appendChild(link)
    }
    link.href = href
  }
  let script = document.getElementById('kivalens-discovery')
  if (!schema) { script?.remove(); return }
  if (!script) {
    script = document.createElement('script')
    script.id = 'kivalens-discovery'
    script.setAttribute('type', 'application/ld+json')
    document.head.appendChild(script)
  }
  script.textContent = JSON.stringify(schema)
}
