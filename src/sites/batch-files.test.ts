import { describe, expect, it } from 'vitest'
import {
  defaultBatchAlias,
  inferBatchFiles,
  validBatchAlias,
} from './batch-files'

describe('batch file aliases', () => {
  it('matches aliases case insensitively in both supported folder layouts', () => {
    const first = inferBatchFiles(
      [{ path: 'Team/Alpha.cpp', source: 'one' }],
      [{ label: 'Alpha' }],
    )
    expect(first.programs[0]).toMatchObject({ name: 'Team', label: 'Alpha' })
    const nested = inferBatchFiles(
      [{ path: 'Team/P2/P2.cpp', source: 'two' }],
      [{ label: 'P2' }],
    )
    expect(nested.programs[0]).toMatchObject({ name: 'Team', label: 'P2' })
  })
  it('requires manual contestant assignment for a bare source in a ZIP', () => {
    const result = inferBatchFiles(
      [{ path: 'bundle.zip/alpha.cpp', source: 'code' }],
      [{ label: 'alpha' }],
    )
    expect(result.programs).toHaveLength(0)
    expect(result.skipped[0].reason).toContain('手动指定')
  })
  it('marks duplicate imports and leaves unmatched files for manual resolution', () => {
    const result = inferBatchFiles(
      [
        { path: 'Alice/aa.cpp', source: 'one' },
        { path: 'alice/AA/aa.cpp', source: 'two' },
        { path: 'Bob/unknown.cpp', source: 'three' },
      ],
      [{ label: 'aa' }],
    )
    expect(result.programs).toHaveLength(0)
    expect(result.skipped.map((item) => item.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('多个源文件'),
        expect.stringContaining('手动指定'),
      ]),
    )
  })
  it('validates and creates bounded aliases', () => {
    expect(validBatchAlias('测试_A-2')).toBe(true)
    expect(validBatchAlias('bad alias')).toBe(false)
    expect(validBatchAlias('x'.repeat(65))).toBe(false)
    expect(defaultBatchAlias('x'.repeat(90))).toHaveLength(64)
  })
})
