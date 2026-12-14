import { describe, expect, it } from 'vitest'
import {
  emptyTestdata,
  flattenTestdata,
  fromLegacyCases,
  isTestdataPath,
  readTestdata,
  scoreTestdata,
  validateTestdata,
} from '../../shared/contracts/testdata'

describe('testdata contract', () => {
  it('creates a blank canonical document and converts legacy cases', () => {
    expect(emptyTestdata()).toEqual({
      files: [],
      groups: [
        {
          id: 'g1',
          name: '测试点',
          score: 100,
          mode: 'sum',
          dependsOn: [],
          cases: [],
        },
      ],
      subtasks: false,
    })
    const legacy = [{ input: '1\n', output: '2\n' }]
    const doc = fromLegacyCases(legacy)
    expect(readTestdata(legacy)).toEqual(doc)
    expect(flattenTestdata(doc)).toEqual([
      { input: '1\n', output: '2\n', path: 'test1.in' },
    ])
  })

  it('validates references, path safety, limits, and legacy compatibility', () => {
    const doc = fromLegacyCases([{ input: 'a', output: 'b' }])
    expect(validateTestdata(doc)).toBeNull()
    expect(isTestdataPath('../secret.in')).toBe(false)
    expect(isTestdataPath('nested/problem.json')).toBe(true)
    expect(validateTestdata({ ...doc, unwanted: true })).toContain('不支持')
    expect(
      validateTestdata({ ...doc, groups: [{ ...doc.groups[0], timeMs: 99 }] }),
    ).toContain('时间限制')
    expect(
      validateTestdata({
        ...doc,
        files: [
          { ...doc.files[0], content: 'x'.repeat(8 * 1024 * 1024 + 1) },
          doc.files[1],
        ],
      }),
    ).toContain('超过 8 MiB')
    expect(() => readTestdata([{ input: 1, output: 'x' }])).toThrow()
  })

  it('awards partial sum scores and gates dependent subtasks', () => {
    const doc = {
      files: [],
      groups: [
        {
          id: 'base',
          name: '基础',
          score: 40,
          mode: 'sum' as const,
          dependsOn: [],
          cases: [
            { input: 'i1.in', output: 'o1.out' },
            { input: 'i2.in', output: 'o2.out' },
          ],
        },
        {
          id: 'sub',
          name: '进阶',
          score: 60,
          mode: 'min' as const,
          dependsOn: ['base'],
          cases: [{ input: 'i3.in', output: 'o3.out' }],
        },
      ],
      subtasks: true,
    }
    expect(scoreTestdata(doc, [true, false, true])).toEqual({
      score: 20,
      groups: [true, false],
    })
    expect(scoreTestdata(doc, [true, true, true])).toEqual({
      score: 100,
      groups: [true, true],
    })
  })

  it('handles dependency diamonds without treating a shared prerequisite as a cycle', () => {
    const doc = {
      files: [],
      groups: [
        {
          id: 'root',
          name: '根',
          score: 25,
          mode: 'min' as const,
          dependsOn: [],
          cases: [{ input: 'a.in', output: 'a.out' }],
        },
        {
          id: 'left',
          name: '左',
          score: 25,
          mode: 'min' as const,
          dependsOn: ['root'],
          cases: [{ input: 'b.in', output: 'b.out' }],
        },
        {
          id: 'right',
          name: '右',
          score: 25,
          mode: 'min' as const,
          dependsOn: ['root'],
          cases: [{ input: 'c.in', output: 'c.out' }],
        },
        {
          id: 'end',
          name: '终',
          score: 25,
          mode: 'min' as const,
          dependsOn: ['left', 'right'],
          cases: [{ input: 'd.in', output: 'd.out' }],
        },
      ],
      subtasks: true,
    }
    expect(scoreTestdata(doc, [true, true, true, true])).toEqual({
      score: 100,
      groups: [true, true, true, true],
    })
  })
})
