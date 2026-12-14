export const MAX_TESTDATA_BYTES = 1024 ** 3
export const MAX_CHUNK_BYTES = 4 * 1024 ** 2
export const MAX_SOURCE_BYTES = 100 * 1024
export const MAX_BATCH_ENTRANTS = 1_000_000
export const MAX_BATCH_TESTS = 10_000_000_000
export const BATCH_PAGE_PROGRAMS = 50

export function withinBatchLimits(entrants: number, tests: number): boolean {
  return (
    Number.isSafeInteger(entrants) &&
    Number.isSafeInteger(tests) &&
    entrants >= 0 &&
    tests >= 0 &&
    entrants <= MAX_BATCH_ENTRANTS &&
    tests <= MAX_BATCH_TESTS
  )
}
