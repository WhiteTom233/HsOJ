import { describe, expect, it } from 'vitest'
import {
  directoryBreadcrumbs,
  selectFileManagerRows,
  sortFileManagerEntries,
} from './file-manager'
import type { FileManagerEntry } from './types'

const entry = (
  id: string,
  name: string,
  kind: FileManagerEntry['kind'] = 'file',
): FileManagerEntry => ({
  id,
  name,
  path: name,
  kind,
  size: 1,
  createdAt: '2026-01-01T00:00:00Z',
})

describe('file manager helpers', () => {
  it('sorts directories first and names naturally', () => {
    expect(
      sortFileManagerEntries([
        entry('f10', '10.txt'),
        entry('f2', '2.txt'),
        entry('d2', 'folder 2', 'directory'),
        entry('d1', 'folder 1', 'directory'),
      ]).map((item) => item.id),
    ).toEqual(['d1', 'd2', 'f2', 'f10'])
  })

  it('builds canonical breadcrumbs including root', () => {
    expect(directoryBreadcrumbs('cases/nested')).toEqual([
      { name: '', path: '' },
      { name: 'cases', path: 'cases' },
      { name: 'nested', path: 'cases/nested' },
    ])
  })

  it('supports single, modifier toggle, and fixed-anchor ranges', () => {
    const rows = ['a', 'b', 'c', 'd'].map((id) => entry(id, id))
    let state = selectFileManagerRows(new Set(), null, rows[0]!, rows, {})
    expect([...state.selected]).toEqual(['a'])
    state = selectFileManagerRows(
      state.selected,
      state.anchor,
      rows[2]!,
      rows,
      {
        ctrlKey: true,
      },
    )
    expect([...state.selected]).toEqual(['a', 'c'])
    state = selectFileManagerRows(state.selected, 'a', rows[3]!, rows, {
      shiftKey: true,
    })
    expect([...state.selected]).toEqual(['a', 'b', 'c', 'd'])
    expect(state.anchor).toBe('a')
    state = selectFileManagerRows(
      state.selected,
      state.anchor,
      rows[1]!,
      rows,
      {
        shiftKey: true,
      },
    )
    expect([...state.selected]).toEqual(['a', 'b'])
    expect(state.anchor).toBe('a')
  })

  it('Ctrl+Shift adds a range while plain Shift replaces it', () => {
    const rows = ['a', 'b', 'c', 'd'].map((id) => entry(id, id))
    const state = selectFileManagerRows(new Set(['d']), 'a', rows[2]!, rows, {
      ctrlKey: true,
      shiftKey: true,
    })
    expect([...state.selected]).toEqual(['d', 'a', 'b', 'c'])
  })
})
