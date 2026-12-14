import { describe, expect, it } from 'vitest'
import { emptyTestdata } from '../../shared/contracts/testdata'
import {
  applyFileOperation,
  expandPaths,
  fileEntries,
} from './problem-file-tree'
import type { Testdata } from '../../shared/contracts/testdata'

const doc = (
  files: Array<{ path: string; content?: string }>,
  folders: string[] = [],
): Testdata => ({
  ...emptyTestdata(),
  files: files.map(({ path, content = '' }) => ({ path, content })),
  folders,
})

describe('problem file tree', () => {
  it('lists implicit folders and renames an implicit folder', () => {
    const source = doc([{ path: 'src/main.in', content: 'x' }])
    expect(fileEntries(source, '')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'src', kind: 'directory' }),
      ]),
    )
    const renamed = applyFileOperation(source, {
      type: 'rename',
      path: 'src',
      to: 'code',
    })
    expect(fileEntries(renamed, 'code')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'main.in', kind: 'file' }),
      ]),
    )
  })

  it('keeps nested empty directories', () => {
    const result = applyFileOperation(doc([]), {
      type: 'mkdir',
      path: 'assets/icons',
    })
    expect(fileEntries(result, 'assets')).toEqual([
      expect.objectContaining({ name: 'icons', kind: 'directory' }),
    ])
    expect(fileEntries(result, 'assets/icons')).toEqual([])
  })

  it('moves files into an existing folder', () => {
    const result = applyFileOperation(
      doc([{ path: 'a.in', content: 'a' }, { path: 'dest/keep.in' }], ['dest']),
      { type: 'move', paths: ['a.in'], directory: 'dest' },
    )
    expect(result.files.map((f) => f.path)).toContain('dest/a.in')
  })

  it('copies into an existing folder with collision suffix before extension', () => {
    const result = applyFileOperation(
      doc(
        [
          { path: 'a.in', content: 'new' },
          { path: 'dest/a.in', content: 'old' },
        ],
        ['dest'],
      ),
      { type: 'copy', paths: ['a.in'], directory: 'dest' },
    )
    expect(result.files).toContainEqual(
      expect.objectContaining({ path: 'dest/a-2.in', content: 'new' }),
    )
  })

  it('renames one test file when other files remain and remaps only its case path', () => {
    const source: Testdata = {
      ...doc([{ path: 'a.in' }, { path: 'b.out' }]),
      groups: [
        {
          id: 'g',
          name: 'group',
          score: 100,
          mode: 'sum',
          dependsOn: [],
          cases: [{ input: 'a.in', output: 'b.out' }],
        },
      ],
    }
    const result = applyFileOperation(source, {
      type: 'rename',
      path: 'a.in',
      to: 'renamed.in',
    })
    expect(result.files.map((file) => file.path)).toEqual([
      'renamed.in',
      'b.out',
    ])
    expect(result.groups[0].cases[0]).toEqual({
      input: 'renamed.in',
      output: 'b.out',
    })
  })

  it('rejects renaming a directory into an existing folder', () => {
    const source = doc([], ['first', 'second'])
    expect(() =>
      applyFileOperation(source, {
        type: 'rename',
        path: 'first',
        to: 'second',
      }),
    ).toThrow()
  })

  it('moves and copies empty folders while preserving explicit folder markers', () => {
    const source = doc([], ['empty', 'target'])
    const moved = applyFileOperation(source, {
      type: 'move',
      paths: ['empty'],
      directory: 'target',
    })
    expect(moved.folders).toContain('target/empty')
    expect(fileEntries(moved, 'target')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'empty', kind: 'directory' }),
      ]),
    )
    const copied = applyFileOperation(source, {
      type: 'copy',
      paths: ['empty'],
      directory: 'target',
    })
    expect(copied.folders).toContain('target/empty')
  })

  it('rejects changing a test data file extension', () => {
    expect(() =>
      applyFileOperation(doc([{ path: 'a.in' }]), {
        type: 'rename',
        path: 'a.in',
        to: 'a.out',
      }),
    ).toThrow()
  })

  it('creates nested folders and renames without overwriting', () => {
    const source = applyFileOperation(
      doc([{ path: 'a.in' }, { path: 'b.in' }]),
      { type: 'mkdir', path: 'folder' },
    )
    expect(() =>
      applyFileOperation(source, { type: 'rename', path: 'a.in', to: 'b.in' }),
    ).toThrow()
  })

  it('rejects moving a folder into itself or a descendant', () => {
    expect(() =>
      applyFileOperation(doc([{ path: 'folder/a.in' }]), {
        type: 'move',
        paths: ['folder'],
        directory: 'folder/child',
      }),
    ).toThrow()
  })

  it('expands paths and delete filters files, folders, and referenced cases', () => {
    const source: Testdata = {
      ...doc([{ path: 'gone/a.in' }, { path: 'stay.in' }], ['gone/empty']),
      groups: [
        {
          id: 'g1',
          name: 'test',
          score: 100,
          mode: 'sum',
          dependsOn: [],
          cases: [{ input: 'gone/a.in', output: 'stay.in' }],
        },
      ],
    }
    expect(expandPaths(source, ['gone'])).toEqual(['gone/a.in'])
    const result = applyFileOperation(source, {
      type: 'delete',
      paths: ['gone'],
    })
    expect(result.files.map((f) => f.path)).toEqual(['stay.in'])
    expect(result.folders).toEqual([])
    expect(result.groups[0].cases).toEqual([])
  })

  it('preserves case options on a moved file operation', () => {
    const source: Testdata = {
      ...doc([{ path: 'a.in' }, { path: 'a.out' }]),
      groups: [
        {
          id: 'g1',
          name: 'test',
          score: 100,
          mode: 'sum',
          dependsOn: [],
          cases: [{ input: 'a.in', output: 'a.out', timeMs: 700 }],
        },
      ],
    }
    const result = applyFileOperation(source, {
      type: 'move',
      paths: ['a.in', 'a.out'],
      directory: 'nested',
    })
    expect(result.groups[0].cases[0]).toMatchObject({
      input: 'nested/a.in',
      output: 'nested/a.out',
      timeMs: 700,
    })
  })
})
