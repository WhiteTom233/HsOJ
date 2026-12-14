import { describe, expect, it } from 'vitest'
import {
  BATCH_PAGE_PROGRAMS,
  MAX_BATCH_ENTRANTS,
  MAX_BATCH_TESTS,
  MAX_CHUNK_BYTES,
  MAX_SOURCE_BYTES,
  MAX_TESTDATA_BYTES,
  withinBatchLimits,
} from '../../shared/contracts/limits'

describe('shared limits', () => {
  it('exports the configured caps', () => {
    expect(MAX_TESTDATA_BYTES).toBe(1024 ** 3)
    expect(MAX_CHUNK_BYTES).toBe(4 * 1024 ** 2)
    expect(MAX_SOURCE_BYTES).toBe(100 * 1024)
    expect(BATCH_PAGE_PROGRAMS).toBe(50)
  })

  it('accepts exact batch limits and rejects values beyond them', () => {
    expect(withinBatchLimits(MAX_BATCH_ENTRANTS, MAX_BATCH_TESTS)).toBe(true)
    expect(withinBatchLimits(MAX_BATCH_ENTRANTS + 1, MAX_BATCH_TESTS)).toBe(
      false,
    )
    expect(withinBatchLimits(MAX_BATCH_ENTRANTS, MAX_BATCH_TESTS + 1)).toBe(
      false,
    )
    expect(withinBatchLimits(1_000_000, 10_000_000_000)).toBe(true)
    expect(withinBatchLimits(-1, 0)).toBe(false)
    expect(withinBatchLimits(0, Number.MAX_SAFE_INTEGER + 1)).toBe(false)
    expect(withinBatchLimits(1.5, 1)).toBe(false)
  })
})
