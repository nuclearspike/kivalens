export const KIVA_LEND_AMOUNT: number
export const BASKET_MAX: number
export function basketRoom(current: number, limits: { maxTotal?: number; addBudget?: number }): number
export function lendAmountFor(stillNeeded: unknown): number
