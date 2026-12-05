import type { RuntimeTranslations } from './runtime.mjs'

/** Translated loan stories in Redis (redisTranslations.mjs); `getClient` defaults to klCache's shared connection. */
export declare function redisTranslations(getClient?: () => Promise<unknown>): RuntimeTranslations
