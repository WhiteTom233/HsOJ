import { describe, expect, it } from 'vitest'
import { recognizeTestdata } from './testdata-import'
import type { TestdataFile } from '../../shared/contracts/testdata'

const f = (path: string, content = ''): TestdataFile => ({ path, content })
const limits = { timeMs: 1000, memoryMb: 256 }

describe('recognizeTestdata', () => {
  it('recognizes LOJ subtasks, path references, defaults, and ungrouped pairs', () => {
    const files = [
      f(
        'problem.json',
        JSON.stringify({
          time: 2,
          memory: 512,
          subtasks: [
            { id: 1, name: 'small', score: 40, cases: ['cases/1.in'] },
            { id: 2, score: 60, cases: ['cases/2.in'] },
          ],
        }),
      ),
      f('cases/1.in', 'a'),
      f('cases/1.out', 'b'),
      f('cases/2.in', 'c'),
      f('cases/2.ans', 'd'),
      f('extra/3.in', 'e'),
      f('extra/3.out', 'f'),
    ]
    const result = recognizeTestdata(files, limits)
    expect(result.format).toBe('loj')
    expect(
      result.groups.map((g) => [g.name, g.score, g.mode, g.cases]),
    ).toEqual([
      ['small', 40, 'min', [{ input: 'cases/1.in', output: 'cases/1.out' }]],
      [
        'Subtask 2',
        60,
        'min',
        [{ input: 'cases/2.in', output: 'cases/2.ans' }],
      ],
      [
        '未分组测试点',
        0,
        'sum',
        [{ input: 'extra/3.in', output: 'extra/3.out' }],
      ],
    ])
    expect(result.limits).toEqual({ timeMs: 2000, memoryMb: 512 })
  })

  it('recognizes UOJ memberships and comma separated multiple memberships', () => {
    const files = [
      f(
        'problem.conf',
        'n_subtasks = 2\nsubtask_score_1 = 30\nsubtask_score_2 = 70\nin_subtask_1 = 1, 2\nin_subtask_2 = 2',
      ),
      f('1.in'),
      f('1.out'),
      f('2.in'),
      f('2.out'),
    ]
    const result = recognizeTestdata(files, limits)
    expect(result.format).toBe('uoj')
    expect(result.groups.map((g) => g.cases.map((c) => c.input))).toEqual([
      ['1.in'],
      ['1.in', '2.in'],
    ])
    expect(result.groups.map((g) => g.score)).toEqual([30, 70])
  })

  it('recognizes Hydro subtasks, dependencies, units, and lets config override problem.yaml', () => {
    const files = [
      f(
        'config.yaml',
        'time: 1s\nmemory: 256m\nsubtasks:\n  - id: base\n    score: 40\n    type: min\n    cases: [1.in]\n  - id: next\n    score: 60\n    type: sum\n    if: [base]\n    time: 1.5s\n    memory: 512m\n    cases: [2.in]',
      ),
      f('problem.yaml', 'time: 3s\nmemory: 1g'),
      f('1.in'),
      f('1.out'),
      f('2.in'),
      f('2.ans'),
    ]
    const result = recognizeTestdata(files, limits)
    expect(result.format).toBe('hydro')
    expect(result.subtasks).toBe(true)
    expect(
      result.groups.map(({ score, mode, timeMs, memoryMb, dependsOn }) => ({
        score,
        mode,
        timeMs,
        memoryMb,
        dependsOn,
      })),
    ).toEqual([
      {
        score: 40,
        mode: 'min',
        timeMs: undefined,
        memoryMb: undefined,
        dependsOn: [],
      },
      {
        score: 60,
        mode: 'sum',
        timeMs: 1500,
        memoryMb: 512,
        dependsOn: ['g1'],
      },
    ])
    expect(result.limits).toEqual({ timeMs: 1000, memoryMb: 256 })
  })

  it('recognizes classic per-file config and keeps distinct point scores', () => {
    const files = [
      f(
        'config.yml',
        'timeLimit: 1500\nmemoryLimit: 131072\n1.in:\n  score: 40\n2.in:\n  score: 60\n  timeLimit: 500\n  memoryLimit: 65536',
      ),
      f('1.in'),
      f('1.out'),
      f('2.in'),
      f('2.ans'),
    ]
    const result = recognizeTestdata(files, limits)
    expect(result.format).toBe('luogu')
    expect(
      result.groups.map((g) => [
        g.score,
        g.mode,
        g.timeMs,
        g.memoryMb,
        g.cases[0],
      ]),
    ).toEqual([
      [
        40,
        'sum',
        undefined,
        undefined,
        { input: '1.in', output: '1.out', timeMs: 1500, memoryMb: 128 },
      ],
      [
        60,
        'sum',
        500,
        64,
        { input: '2.in', output: '2.ans', timeMs: 500, memoryMb: 64 },
      ],
    ])
    expect(result.limits).toEqual({ timeMs: 1500, memoryMb: 128 })
  })

  it('uses problem.yaml defaults and safe generic same-directory pairing', () => {
    const result = recognizeTestdata(
      [
        f('problem.yaml', 'time: 2.5s\nmemory: 512m'),
        f('a/2.in'),
        f('a/2.out'),
        f('b/2.in'),
        f('2.in'),
        f('2.out'),
      ],
      limits,
    )
    expect(result.format).toBe('hydro')
    expect(result.limits).toEqual({ timeMs: 2500, memoryMb: 512 })
    expect(result.groups[0]?.cases.map((c) => c.input)).toEqual([
      '2.in',
      'a/2.in',
    ])
    expect(result.warnings).toContain(
      '输入文件 b/2.in 缺少同目录 .out/.ans 答案文件，已跳过',
    )
  })

  it('handles malformed metadata gracefully and warns about missing pairs', () => {
    const result = recognizeTestdata(
      [f('config.yml', 'subtasks: ['), f('missing.in')],
      limits,
    )
    expect(result.format).toBe('generic')
    expect(
      result.warnings.some((warning) => warning.includes('格式无效')),
    ).toBe(true)
    expect(
      result.warnings.some((warning) => warning.includes('缺少同目录')),
    ).toBe(true)
  })
})
