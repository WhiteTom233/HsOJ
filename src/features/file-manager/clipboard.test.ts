import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearFileManagerClipboard,
  getFileManagerClipboard,
  setFileManagerClipboard,
} from './clipboard'
import type { FileManagerEntry } from './types'

const file: FileManagerEntry = {
  id: 'file-1',
  fileId: 'object-1',
  path: 'a.txt',
  name: 'a.txt',
  kind: 'file',
  size: 1,
  createdAt: '2026-01-01T00:00:00Z',
}

beforeEach(() => clearFileManagerClipboard())

describe('file manager session clipboard', () => {
  it('records copy/cut intent without changing source entries', () => {
    const copy = setFileManagerClipboard('drive:user-1', 'copy', [file])!
    expect(copy.entries).toEqual([file])
    expect(copy.entries[0]).not.toBe(file)
    const cut = setFileManagerClipboard('drive:user-1', 'cut', [file])!
    expect(cut.mode).toBe('cut')
    expect(file.path).toBe('a.txt')
  })

  it('scopes intents and clears only the expected successful paste', () => {
    const first = setFileManagerClipboard('problem:one', 'cut', [file])!
    clearFileManagerClipboard('drive:user-1', first.nonce)
    expect(getFileManagerClipboard()?.nonce).toBe(first.nonce)
    const second = setFileManagerClipboard('problem:one', 'cut', [file])!
    clearFileManagerClipboard('problem:one', first.nonce)
    expect(getFileManagerClipboard()?.nonce).toBe(second.nonce)
    clearFileManagerClipboard('problem:one', second.nonce)
    expect(getFileManagerClipboard()).toBeNull()
  })

  it('keeps copy intents until explicitly replaced or cleared', () => {
    const copy = setFileManagerClipboard('drive:user-1', 'copy', [file])!
    clearFileManagerClipboard(copy.space, copy.nonce)
    expect(getFileManagerClipboard()).toBeNull()
  })
})
