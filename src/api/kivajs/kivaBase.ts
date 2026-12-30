import pLimit from 'p-limit'

export const limiter = pLimit(8)
export const limiterTwo = pLimit(8)

export const apiOptions = { maxConcurrent: 8, appId: 'org.kiva.kivalens' }

export class HttpStatusError extends Error {
  readonly status: number
  constructor(status: number) { super(`HTTP ${status}`); this.status = status }
}

export function setAPIOptions(options: Partial<typeof apiOptions>): void {
  Object.assign(apiOptions, options)
  if (options.maxConcurrent) {
    limiter.concurrency = options.maxConcurrent
  }
}

export async function getUrl(
  url: string,
  options?: { parseJSON?: boolean; includeRequestedWith?: boolean; timeoutMs?: number; signal?: AbortSignal }
): Promise<any> {
  const opts = { parseJSON: true, ...options }
  const headers: Record<string, string> = { Accept: 'application/json,*/*' }
  if (opts.includeRequestedWith) headers['X-Requested-With'] = 'XMLHttpRequest'
  const timeout = opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined
  const signal = timeout && opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout ?? opts.signal
  const response = await fetch(url, { headers, ...(signal ? { signal } : {}) })
  if (!response.ok) throw new HttpStatusError(response.status)
  return opts.parseJSON ? response.json() : response.text()
}

export async function postUrl(
  url: string,
  query: string,
  options?: { parseJSON?: boolean; includeRequestedWith?: boolean; timeoutMs?: number }
): Promise<any> {
  const opts = { parseJSON: true, ...options }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json;charset=UTF-8',
    Accept: 'application/json,*/*',
  }
  if (opts.includeRequestedWith) headers['X-Requested-With'] = 'XMLHttpRequest'
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query }),
    ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
  })
  // Kiva's answer is not quoted: it can name a lender, and the message reaches the error collector.
  if (!response.ok) throw new HttpStatusError(response.status)
  return opts.parseJSON ? response.json() : response.text()
}

export function serialize(obj: Record<string, any>, prefix?: string): string {
  const parts: string[] = []
  for (const [p, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    const k = prefix ? `${prefix}[${p}]` : p
    if (typeof v === 'object' && !Array.isArray(v)) {
      parts.push(serialize(v, k))
    } else {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    }
  }
  return parts.join('&')
}
