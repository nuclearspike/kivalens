export declare const searchRegionCodes: readonly string[]
export declare function regionCode(name: string): string | undefined
export declare function borrowerRegions(partners?: readonly { countries?: readonly { iso_code: string; region: string }[] }[]): {
  nameOf: (loan: { location?: { country_code?: string } }) => string | undefined
  codeOf: (loan: { location?: { country_code?: string } }) => string | undefined
}
