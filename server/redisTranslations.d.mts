import type { RuntimeTranslations } from './runtime.mjs'

/** How long one call waits for Redis. */
export declare const REDIS_WAIT_MS: number
/**
 * Translated loan stories in Redis (redisTranslations.mjs). `getClient` defaults to
 * klCache's shared connection; `waitMs` and `restMs` to how long a call waits for
 * Redis and how long calls are then refused at once.
 */
export declare function redisTranslations(
  getClient?: () => Promise<unknown>,
  options?: { waitMs?: number; restMs?: number; configured?: boolean },
): RuntimeTranslations
