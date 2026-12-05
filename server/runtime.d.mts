export interface RuntimeCache {
  get(key: string, maxAgeMs?: number): Promise<string | null>
  set(key: string, value: string): Promise<boolean>
  cleanup(options?: { prefix?: string; maxAgeMs?: number; maxFiles?: number; maxBytes?: number }): Promise<string[]>
}
export interface RuntimeSnapshots {
  save(snapshot: unknown, log?: (msg: string) => void): Promise<void>
  load(log?: (msg: string) => void): Promise<unknown | null>
}
export interface RuntimeUsage {
  getSpend(month: string): Promise<number>
  addSpend(month: string, usd: number): Promise<void>
  pushLog(entry: Record<string, unknown>): Promise<void>
  dayLogs(day: string): Promise<Array<Record<string, unknown>>>
  claimDigest(day: string): Promise<boolean>
  clearThrough(day: string): Promise<void>
  recent(n: number): Promise<Array<Record<string, unknown>>>
}
export interface StoredTranslation {
  hash: string
  text: string
  /** When the English it was made from was read (ms since the epoch). */
  sourceAt?: number
}
export interface RuntimeTranslations {
  get(loanId: number, lang: string): Promise<StoredTranslation | null>
  /** False when refused: the loan was reported closed, or a translation of a newer reading is kept. */
  put(loanId: number, lang: string, entry: StoredTranslation, keepUntil: number, maxEntries: number): Promise<boolean>
  /** Deletes every language of these loans; with closedForMs, refuses new entries for them that long. */
  forget(loanIds: number[], closedForMs?: number): Promise<number>
  /** Loans with a translation written before `writtenBefore` (ms since the epoch; all when omitted). */
  loanIds(writtenBefore?: number): Promise<number[]>
  claim(slot: string, ms: number): Promise<string | null>
  claimed(slot: string): Promise<boolean>
  release(slot: string, token: string): Promise<void>
  count(bucket: string, windowMs: number): Promise<number>
}
export declare function memoryCache(): RuntimeCache
export declare function memoryTranslations(): RuntimeTranslations
export declare const noSnapshots: RuntimeSnapshots
export declare function memoryUsage(): RuntimeUsage
export declare function configureRuntime(parts: Partial<{ cache: RuntimeCache; snapshots: RuntimeSnapshots; usage: RuntimeUsage; translations: RuntimeTranslations }>): void
export declare function resetRuntime(): void
export declare const cache: RuntimeCache
export declare const snapshots: RuntimeSnapshots
export declare const usage: RuntimeUsage
export declare const translations: RuntimeTranslations
