import type { Testdata, TestdataFile } from '../../shared/contracts/testdata'

import { MAX_CHUNK_BYTES } from '../../shared/contracts/limits'

const CHUNK_BYTES = MAX_CHUNK_BYTES
const MAX_MANIFEST_BYTES = 18 * 1024 * 1024
const CHUNK_THRESHOLD = 2 * 1024

function bytesOf(file: TestdataFile): number {
  return (
    file.localBlob?.size ?? new TextEncoder().encode(file.content).byteLength
  )
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  const stride = 0x8000
  for (let offset = 0; offset < bytes.length; offset += stride) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + stride, bytes.length)),
    )
  }
  return btoa(binary)
}

async function postChunk(blob: Blob): Promise<{ id: string; bytes: number }> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const response = await fetch('/api/problem-data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: encodeBase64(bytes) }),
  })
  if (!response.ok) throw new Error(`测试数据上传失败（${response.status}）`)
  const result = (await response.json()) as { id?: unknown; bytes?: unknown }
  if (
    typeof result.id !== 'string' ||
    typeof result.bytes !== 'number' ||
    result.bytes !== blob.size
  )
    throw new Error('测试数据上传响应无效')
  return { id: result.id, bytes: result.bytes }
}

export async function prepareTestdata(
  doc: Testdata,
  onProgress?: (done: number, total: number) => void,
): Promise<Testdata> {
  const files = doc.files
  const total = files.reduce(
    (sum, file) =>
      sum +
      (file.chunks?.length
        ? file.chunks.reduce((n, c) => n + c.bytes, 0)
        : bytesOf(file)),
    0,
  )
  const docBytes = files.reduce((sum, file) => sum + bytesOf(file), 0)
  const inlineMode = docBytes <= 1024 * 1024
  let done = 0
  onProgress?.(done, total)
  const prepared: TestdataFile[] = []
  let manifestSize = 0
  for (const file of files) {
    const size = bytesOf(file)
    if (file.chunks?.length) {
      const next = {
        path: file.path,
        content: '',
        chunks: file.chunks,
        ...(file.createdAt ? { createdAt: file.createdAt } : {}),
      }
      prepared.push(next)
      manifestSize += new TextEncoder().encode(JSON.stringify(next)).byteLength
      if (manifestSize > MAX_MANIFEST_BYTES)
        throw new Error('测试数据清单超过服务器限制')
      done += file.chunks.reduce((n, chunk) => n + chunk.bytes, 0)
      onProgress?.(done, total)
      continue
    }
    const shouldChunk =
      Boolean(file.localBlob) || (!inlineMode && size > CHUNK_THRESHOLD)
    let next: TestdataFile
    if (shouldChunk) {
      const blob =
        file.localBlob ?? new Blob([file.content], { type: 'text/plain' })
      const chunks = [...(file.chunks ?? [])]
      for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
        const chunk = await postChunk(
          blob.slice(offset, Math.min(blob.size, offset + CHUNK_BYTES)),
        )
        chunks.push(chunk)
        done += chunk.bytes
        onProgress?.(done, total)
      }
      next = {
        path: file.path,
        content: '',
        chunks,
        ...(file.createdAt ? { createdAt: file.createdAt } : {}),
      }
      if (blob.size === 0) done += 0
    } else {
      next = { ...file, localBlob: undefined }
      done += size
      onProgress?.(done, total)
    }
    prepared.push(next)
    manifestSize += new TextEncoder().encode(JSON.stringify(next)).byteLength
    if (manifestSize > MAX_MANIFEST_BYTES)
      throw new Error('测试数据清单超过服务器限制')
  }
  return { ...doc, files: prepared }
}

export async function testdataFileBlob(file: TestdataFile): Promise<Blob> {
  if (file.localBlob) return file.localBlob
  if (!file.chunks?.length)
    return new Blob([file.content], { type: 'text/plain' })
  const parts: Blob[] = []
  let total = 0
  for (const chunk of file.chunks) {
    if (
      !Number.isSafeInteger(chunk.bytes) ||
      chunk.bytes < 0 ||
      chunk.bytes > CHUNK_BYTES
    )
      throw new Error('测试数据分块大小无效')
    const response = await fetch(
      `/api/problem-data/${encodeURIComponent(chunk.id)}`,
    )
    if (!response.ok) throw new Error(`测试数据下载失败（${response.status}）`)
    const blob = await response.blob()
    if (blob.size !== chunk.bytes) throw new Error('测试数据分块大小不匹配')
    total += blob.size
    if (!Number.isSafeInteger(total)) throw new Error('测试数据文件过大')
    parts.push(blob)
  }
  return new Blob(parts, { type: 'text/plain' })
}
