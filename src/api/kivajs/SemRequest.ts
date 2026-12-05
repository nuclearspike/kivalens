import { limiter, serialize, getUrl } from './kivaBase'

export class SemRequest {
  private serverAndBasePath: string
  private asJSON: boolean
  private requestedWith: boolean
  private defaultParams: Record<string, any>
  private ttlSecs: number
  private cache: Map<string, { promise: Promise<any>; requested: number }>

  constructor(
    serverAndBasePath: string,
    asJSON: boolean,
    requestedWith: boolean,
    defaultParams: Record<string, any>,
    ttlSecs: number
  ) {
    this.serverAndBasePath = serverAndBasePath
    this.asJSON = asJSON
    this.requestedWith = requestedWith
    this.defaultParams = defaultParams
    this.ttlSecs = ttlSecs || 0
    this.cache = new Map()
  }

  async semGet(
    path: string,
    params?: Record<string, any>
  ): Promise<any> {
    return limiter(() => this.raw(path, params))
  }

  async raw(
    path: string,
    params?: Record<string, any>
  ): Promise<any> {
    const mergedParams = serialize({ ...this.defaultParams, ...params })
    const qs = mergedParams ? `?${mergedParams}` : ''
    return getUrl(`${this.serverAndBasePath}${path}${qs}`, {
      parseJSON: this.asJSON,
      includeRequestedWith: this.requestedWith,
    })
  }

  /**
   * Drops the cached answer for this request, so the next get asks again. For an answer that arrived but
   * could not be used: the cache keeps every answer that arrives, usable or not. Given the promise `get`
   * returned for that answer, it drops the answer only if it is still the one cached, so a late bad answer
   * never takes a newer good one with it.
   */
  forget(path?: string, params?: Record<string, unknown>, answer?: Promise<unknown>): void {
    const key = `${path || ''}?${JSON.stringify(params || {})}`
    if (answer === undefined || this.cache.get(key)?.promise === answer) this.cache.delete(key)
  }

  /**
   * The cached promise itself when there is one, so `forget` can tell one answer from another. Never throws:
   * anything that goes wrong is the returned promise's rejection.
   */
  get(
    path?: string,
    params?: Record<string, any>,
    getOpts?: { semaphored?: boolean; useCache?: boolean }
  ): Promise<any> {
    try {
      return this.cachedGet(path || '', params || {}, { semaphored: true, useCache: true, ...getOpts })
    } catch (error) {
      return Promise.reject(error)
    }
  }

  private cachedGet(p: string, par: Record<string, unknown>, opts: { semaphored: boolean; useCache: boolean }): Promise<unknown> {
    const key = `${p}?${JSON.stringify(par)}`

    if (opts.useCache) {
      const cached = this.cache.get(key)
      if (cached) {
        return cached.promise
      }
    }

    const promise = opts.semaphored
      ? this.semGet(p, par)
      : this.raw(p, par)

    if (this.ttlSecs > 0) {
      const entry = { promise, requested: Date.now() }
      this.cache.set(key, entry)
      // Each removal takes only this entry: after a forget, a newer answer may hold the key.
      const remove = () => {
        if (this.cache.get(key) === entry) this.cache.delete(key)
      }
      setTimeout(remove, this.ttlSecs * 1000)
      // Never serve a failure from cache — evict so the next call retries.
      promise.catch(remove)
    }

    return promise
  }
}
