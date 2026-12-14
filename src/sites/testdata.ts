import {
  isTestdataPath,
  type TestdataCase,
  type TestdataFile,
} from '../../shared/contracts/testdata'

export const MAX_TESTDATA_FILES = 1100
export const MAX_TESTDATA_CASES = 500
export { MAX_TESTDATA_BYTES } from '../../shared/contracts/limits'
import { MAX_TESTDATA_BYTES } from '../../shared/contracts/limits'
const LARGE_FILE_BYTES = 64 * 1024

export function naturalPathSort(a: string, b: string): number {
  return (
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) ||
    a.localeCompare(b)
  )
}

export function safeTestdataPath(path: string): boolean {
  return isTestdataPath(path)
}

export function pairPaths(paths: string[]): TestdataCase[] {
  const byBase = new Map<
    string,
    { input?: string; out?: string; ans?: string }
  >()
  for (const path of paths) {
    if (!safeTestdataPath(path)) continue
    const match = /\.(in|out|ans)$/i.exec(path)
    if (!match) continue
    const base = path.slice(0, -match[0].length)
    const key = base.toLowerCase()
    const row = byBase.get(key) ?? {}
    const ext = match[1].toLowerCase()
    if (ext === 'in' && !row.input) row.input = path
    if (ext === 'out' && !row.out) row.out = path
    if (ext === 'ans' && !row.ans) row.ans = path
    byBase.set(key, row)
  }
  return [...byBase.values()]
    .filter((row): row is { input: string; out?: string; ans?: string } =>
      Boolean(row.input && (row.out || row.ans)),
    )
    .sort((a, b) => naturalPathSort(a.input, b.input))
    .map((row) => ({ input: row.input, output: row.out ?? row.ans! }))
}

function validArchivePath(path: string): boolean {
  return (
    Boolean(path) &&
    path.length <= 240 &&
    !path.startsWith('/') &&
    !/[\\:\u0000-\u001f\u007f]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}

export async function readImportFiles(
  files: File[],
  onSkipped?: (path: string) => void,
): Promise<TestdataFile[]> {
  const JSZip = (await import('jszip')).default
  const result: TestdataFile[] = []
  let total = 0
  const add = (path: string, content: string, localBlob?: Blob) => {
    if (!safeTestdataPath(path)) throw new Error(`不安全的文件路径：${path}`)
    total += localBlob?.size ?? new TextEncoder().encode(content).byteLength
    if (total > MAX_TESTDATA_BYTES) throw new Error('导入内容超过 1 GiB 限制')
    result.push({ path, content, ...(localBlob ? { localBlob } : {}) })
    if (result.length > MAX_TESTDATA_FILES)
      throw new Error('文件数量超过 1100 个限制')
  }
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      if (file.size > MAX_TESTDATA_BYTES)
        throw new Error('ZIP 文件超过 1 GiB 限制')
      const zip = await JSZip.loadAsync(await file.arrayBuffer())
      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue
        const originalPath = (
          entry as typeof entry & { unsafeOriginalName?: string }
        ).unsafeOriginalName
        if (
          originalPath &&
          (!validArchivePath(originalPath) || originalPath !== path)
        )
          throw new Error(`ZIP 包含不安全或歧义路径：${originalPath}`)
        if (!validArchivePath(path))
          throw new Error(`ZIP 包含不安全路径：${path}`)
        if (!safeTestdataPath(path)) {
          onSkipped?.(path)
          continue
        }
        const size =
          (entry as typeof entry & { _data?: { uncompressedSize?: number } })
            ._data?.uncompressedSize ?? 0
        if (size > MAX_TESTDATA_BYTES || size + total > MAX_TESTDATA_BYTES)
          throw new Error('ZIP 内文件超过限制')
        const blob = await new Promise<Blob>((resolve, reject) => {
          const chunks: ArrayBuffer[] = []
          let received = 0
          const stream = (
            entry as typeof entry & {
              internalStream(type: 'uint8array'): {
                on(event: string, callback: (chunk: Uint8Array) => void): any
                pause(): void
                resume(): void
              }
            }
          )
            .internalStream('uint8array')
            .on('data', (chunk: Uint8Array) => {
              received += chunk.byteLength
              if (received + total > MAX_TESTDATA_BYTES) {
                stream.pause()
                reject(new Error('导入内容超过 1 GiB 限制'))
                return
              }
              chunks.push(chunk.slice().buffer as ArrayBuffer)
            })
            .on('error', reject)
            .on('end', () => resolve(new Blob(chunks)))
          stream.resume()
        })
        if (blob.size > LARGE_FILE_BYTES && /\.(in|out|ans)$/i.test(path))
          add(path, '', blob)
        else add(path, await blob.text())
      }
    } else {
      const path =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name
      if (safeTestdataPath(path)) {
        if (file.size + total > MAX_TESTDATA_BYTES)
          throw new Error('导入内容超过 1 GiB 限制')
        if (file.size > LARGE_FILE_BYTES && /\.(in|out|ans)$/i.test(path))
          add(path, '', file)
        else add(path, await file.text())
      } else if (validArchivePath(path)) onSkipped?.(path)
      else throw new Error(`不安全的文件路径：${path}`)
    }
  }
  const seen = new Set<string>()
  for (const file of result) {
    const key = file.path.toLowerCase()
    if (seen.has(key)) throw new Error(`导入路径重复：${file.path}`)
    seen.add(key)
  }
  if (pairPaths(result.map((file) => file.path)).length > MAX_TESTDATA_CASES)
    throw new Error('测试用例超过 500 个限制')
  return result.sort((a, b) => naturalPathSort(a.path, b.path))
}
