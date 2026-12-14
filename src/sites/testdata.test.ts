import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import {
  pairPaths,
  safeTestdataPath,
  naturalPathSort,
  readImportFiles,
} from './testdata'

describe('testdata file utilities', () => {
  it('pairs in and out files by full relative stem, preferring out to ans', () => {
    expect(
      pairPaths([
        'cases/10.in',
        'cases/10.ans',
        'cases/10.out',
        'other/10.ans',
        '2.in',
        '2.out',
      ]),
    ).toEqual([
      { input: '2.in', output: '2.out' },
      { input: 'cases/10.in', output: 'cases/10.out' },
    ])
  })
  it('never pairs across directories and naturally sorts numeric stems', () => {
    expect(
      pairPaths(['10.in', '2.in', 'sub/1.out', 'sub/1.in', '1.out']),
    ).toEqual([{ input: 'sub/1.in', output: 'sub/1.out' }])
  })
  it('rejects traversal, absolute, hidden and platform-specific paths', () => {
    for (const path of [
      '../x.in',
      '/x.in',
      'a//b.in',
      'a/./b.in',
      'a\\b.in',
      'a\0b.in',
    ])
      expect(safeTestdataPath(path)).toBe(false)
    expect(safeTestdataPath('cases/2.in')).toBe(true)
  })
  it('sorts folders and numbered files naturally', () => {
    expect(['x/10.in', 'x/2.in', 'a/1.in'].sort(naturalPathSort)).toEqual([
      'a/1.in',
      'x/2.in',
      'x/10.in',
    ])
  })
  it('retains large direct input files as Blob and enforces aggregate cap', async () => {
    const large = new File([new Uint8Array(65 * 1024)], 'large.in')
    const imported = await readImportFiles([large])
    expect(imported[0].content).toBe('')
    expect(imported[0].localBlob?.size).toBe(large.size)
    const tooLarge = { name: 'huge.in', size: 1024 ** 3 + 1 } as File
    await expect(readImportFiles([tooLarge])).rejects.toThrow(/1 GiB/)
  })
  it('imports a generated ZIP through arrayBuffer', async () => {
    const zip = new JSZip()
    zip.file('folder/1.in', 'input')
    zip.file('folder/1.ans', 'answer')
    const bytes = await zip.generateAsync({ type: 'arraybuffer' })
    const file = new File([bytes], 'cases.zip', { type: 'application/zip' })
    await expect(readImportFiles([file])).resolves.toEqual([
      { path: 'folder/1.ans', content: 'answer' },
      { path: 'folder/1.in', content: 'input' },
    ])
  })
})
