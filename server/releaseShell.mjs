import { readFile } from 'node:fs/promises'
import path from 'node:path'

// Traverse static imports only. Lazy charts and unrelated pages stay lazy.
export function searchModules(manifest) {
  const seen = new Set()
  function visit(key) {
    if (seen.has(key)) return
    seen.add(key)
    const chunk = manifest[key]
    if (!chunk) throw new Error(`Missing Vite chunk: ${key}`)
    for (const child of chunk.imports || []) visit(child)
  }
  visit('index.html')
  const initial = new Set(seen)
  visit('src/components/Search.tsx')
  return [...seen].filter((key) => !initial.has(key)).map((key) => '/' + manifest[key].file)
}

// Coalesce simultaneous first requests. A failed read must not poison the process.
export function releaseShell(dir, read = readFile) {
  let pending
  async function load() {
    const [plain, list] = await Promise.all([
      read(path.join(dir, 'index.html'), 'utf8'),
      read(path.join(dir, 'search-modules.json'), 'utf8').catch(() => '[]'),
    ])
    const links = JSON.parse(list)
      .filter((url) => /^\/assets\/[\w.-]+\.js$/.test(url))
      .map((url) => `<link rel="modulepreload" crossorigin fetchpriority="low" href="${url}">`)
      .join('')
    return { plain, search: plain.replace('</head>', links + '</head>') }
  }
  return async (isSearch) => {
    pending ??= load().catch((error) => {
      pending = undefined
      throw error
    })
    const templates = await pending
    return isSearch ? templates.search : templates.plain
  }
}
