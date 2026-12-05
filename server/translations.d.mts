/** A loan's story translated once into each language and kept while it raises money (translations.mjs). */
export declare const MAX_ENTRIES: number
export declare const CLAIM_MS: number
export declare function sourceHash(text: string): string
export declare function keepUntil(loan: { planned_expiration_date?: string | null } | null | undefined, now?: number): number
export declare class TranslationFailed extends Error {
  code: string
  constructor(code: string, message: string)
}
export declare class TranslationRefused extends Error {
  status: number
  code: string
  headers: Record<string, string>
  constructor(status: number, code: string, headers?: Record<string, string>)
}
export declare const CLOSED_HOLD_MS: number
export declare function storedTranslation(loanId: number, lang: string, source: string): Promise<string | null>
export declare function sharedTranslation(options: {
  loanId: number
  lang: string
  source: string
  sourceAt?: number
  loan?: { planned_expiration_date?: string | null } | null
  deadline?: number
  translate: (source: string) => Promise<string>
  admit?: () => Promise<void>
  log?: (line: string) => void
}): Promise<{ text: string; made: boolean }>
export declare function forgetLoans(ids: number[], options?: { closed?: boolean; log?: (line: string) => void }): Promise<number>
export declare function sweepTranslations(fundraising: Set<number>, log?: (line: string) => void, listedAt?: number): Promise<number>
export declare function sweepOnTimer(
  state: { fundraisingIds?: Set<number>; fundraisingAt?: number; fundraisingListedAt?: number },
  lookup: (ids: number[]) => Promise<Array<{ id: number; status: string; kl_status_source?: string } | undefined>>,
  options: { freshMs: number; log?: (line: string) => void; now?: number },
): Promise<number>
export declare function closedAtKiva(loan: { status?: string; kl_status_source?: string } | null | undefined): boolean
