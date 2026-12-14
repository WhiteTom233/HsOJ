import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from '@vue/server-renderer'
import TestdataWorkspace from './TestdataWorkspace.vue'
import type { Testdata, TestdataLimits } from '../../shared/contracts/testdata'

const renderWorkspace = (model: Testdata, limits: TestdataLimits) =>
  renderToString(
    createSSRApp({
      render: () =>
        h(TestdataWorkspace, {
          modelValue: model,
          'onUpdate:modelValue': (value: Testdata) =>
            Object.assign(model, value),
          limits,
          'onUpdate:limits': (value: TestdataLimits) =>
            Object.assign(limits, value),
        }),
    }),
  )

describe('TestdataWorkspace render smoke test', () => {
  it('renders nested files, groups, scoring controls, and case labels', async () => {
    const model: Testdata = {
      files: [
        { path: 'samples/basic/1.in', content: '2 3\n' },
        { path: 'samples/basic/1.out', content: '5\n' },
      ],
      groups: [
        {
          id: 'basic',
          name: 'Basic cases',
          score: 100,
          mode: 'sum',
          dependsOn: [],
          cases: [
            { input: 'samples/basic/1.in', output: 'samples/basic/1.out' },
          ],
        },
      ],
      subtasks: false,
    }
    const html = await renderWorkspace(model, { timeMs: 2000, memoryMb: 256 })
    expect(html).toContain('测试数据工作台')
    expect(html).toContain('测试数据文件')
    expect(html).toContain('samples/basic/1.in')
    expect(html).toContain('测试点分组')
    expect(html).toContain('Basic cases')
    expect(html).toContain('新建分组')
    expect(html).toContain('100 / 100 分')
    expect(html).toContain('将左侧文件树中的 .in / .out / .ans 拖到此处以加入')
    expect(html).toContain('4 / 2 字节')
  })

  it('shows stored byte sizes for chunk-backed files with empty inline content', async () => {
    const model: Testdata = {
      files: [
        {
          path: 'large.in',
          content: '',
          chunks: [{ id: 'in-1', bytes: 4096 }],
        },
        {
          path: 'large.out',
          content: '',
          chunks: [{ id: 'out-1', bytes: 2048 }],
        },
      ],
      groups: [
        {
          id: 'large',
          name: 'Large',
          score: 100,
          mode: 'sum',
          dependsOn: [],
          cases: [{ input: 'large.in', output: 'large.out' }],
        },
      ],
      subtasks: false,
    }
    const html = await renderWorkspace(model, { timeMs: 2000, memoryMb: 256 })
    expect(html).toContain('4096 / 2048 字节')
    expect(html).not.toContain('0 / 0 字节')
  })

  it('renders an empty file tree and empty group workspace', async () => {
    const model: Testdata = {
      files: [],
      groups: [
        {
          id: 'empty',
          name: 'Empty group',
          score: 100,
          mode: 'min',
          dependsOn: [],
          cases: [],
        },
      ],
      subtasks: false,
    }
    const html = await renderWorkspace(model, { timeMs: 2000, memoryMb: 256 })
    expect(html).toContain('此目录没有文件')
    expect(html).toContain('Empty group')
    expect(html).toContain('拖入文件或从文件树选择测试数据')
    expect(html).toContain('0 个测试点 · 100 / 100 分')
  })
})
