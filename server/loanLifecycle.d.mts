import type { KLState } from './klCore.mjs'

export const RECENTLY_FUNDED_TTL_MS: number
export function recentlyFunded(state: KLState, now?: number): Array<{ id: number; fundedAt: string }>
export function observeFundedLoans(state: KLState, loans: Array<{ id: number; status?: string; funded_date?: string }>, now?: number, ask?: number): Array<{ id: number; fundedAt: string }>
export const KIVA_LOOKUP_HEADERS: Readonly<Record<string, string>>
export type KnownClosed = { status: 'funded' | 'expired' | 'unavailable'; checkedAt?: string; fundedAt?: string }
export function nextAsk(state: KLState): number
export function noteRefreshDetails(state: KLState, details: Array<{ id: number; status?: string }>, ask: number, checkedAt?: string): void
export const LOOKUP_DEADLINE_MS: number
export function pruneLookups(state: KLState, now?: number): void
export function knownClosed(state: KLState, id: number, now?: number): KnownClosed | null
export function withoutKnownClosed<T extends { id: number }>(state: KLState, loans: T[], now?: number): T[]
