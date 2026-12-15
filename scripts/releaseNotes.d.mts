interface Release {
  date: string
  items: string[]
}

export function releaseDay(now?: Date): string
export function recentReleases(releases: Release[], today?: string): Release[]
export const notesPath: string
export function releaseKeys(releases: Release[]): Set<string>
export function checkReleaseUpdate(git: (...args: string[]) => string, from: string, to: string, today?: string): string
