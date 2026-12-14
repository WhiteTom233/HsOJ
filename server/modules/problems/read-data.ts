import type { Env } from '../../core/types'
import type { Testdata } from '../../../shared/contracts/testdata'
import { readTestdata } from '../../../shared/contracts/testdata'

/** Compare against chunked UTF-8 text while retaining only decoder and whitespace state. */
export async function matchesChunkedText(
  env: Env,
  file: { content: string; chunks?: { id: string; bytes: number }[] },
  answer: string,
): Promise<boolean> {
  const expected = normalizeText(answer)
  if (!file.chunks?.length) return normalizeText(file.content) === expected
  let index = 0
  let pendingCount = 0
  let pendingMatches = true
  let mismatch = false
  const compare = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (ch === ' ' || ch === '\t') {
        if (expected[index + pendingCount] !== ch) pendingMatches = false
        pendingCount++
        continue
      }
      const lineBreak =
        ch === '\r' || ch === '\n' || ch === '\u2028' || ch === '\u2029'
      if (pendingCount) {
        if (!lineBreak) {
          if (!pendingMatches) mismatch = true
          index += pendingCount
        }
        pendingCount = 0
        pendingMatches = true
      }
      if (index < expected.length) {
        if (expected[index] !== ch) mismatch = true
        index++
      } else if (!/\s/.test(ch)) mismatch = true
    }
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const chunk of file.chunks) {
    const obj = await env.BUCKET.get(`testdata-parts/${chunk.id}`)
    if (!obj) throw new Error('testdata_chunk_missing')
    const bytes = new Uint8Array(await obj.arrayBuffer())
    if (bytes.byteLength !== chunk.bytes)
      throw new Error('testdata_chunk_size_mismatch')
    compare(decoder.decode(bytes, { stream: true }))
    if (mismatch) return false
  }
  compare(decoder.decode())
  return !mismatch && index === expected.length
}
function normalizeText(value: string): string {
  return value.replace(/[\t ]+$/gm, '').trimEnd()
}

export async function* streamJobJson(
  env: Env,
  job: Record<string, unknown>,
  doc: Testdata,
): AsyncGenerator<string> {
  const { tests: _tests, testdata: _doc, ...metadata } = job
  yield '{"job":' + JSON.stringify(metadata).slice(0, -1) + ',"tests":['
  const files = new Map(doc.files.map((file) => [file.path, file]))
  let index = 0
  for (const group of doc.groups) {
    for (const test of group.cases) {
      const input = files.get(test.input)
      const expected = files.get(test.output)
      if (!input || !expected) throw new Error('testdata_file_missing')
      if (index++) yield ','
      yield '{"input":'
      yield* fileJson(env, input)
      yield ',"expected":'
      yield* fileJson(env, expected)
      const timeMs = test.timeMs ?? group.timeMs
      const memoryMb = test.memoryMb ?? group.memoryMb
      if (timeMs !== undefined) yield ',"timeMs":' + String(timeMs)
      if (memoryMb !== undefined) yield ',"memoryMb":' + String(memoryMb)
      yield '}'
    }
  }
  yield ']}}'
}

export async function* streamJobManifest(
  job: Record<string, unknown>,
  doc: Testdata,
): AsyncGenerator<string> {
  const { tests: _tests, testdata: _doc, ...metadata } = job
  yield '{"job":' + JSON.stringify(metadata).slice(0, -1) + ',"testdata":{"files":['
  for (let i = 0; i < doc.files.length; i++) {
    const { content, ...fileMetadata } = doc.files[i]
    if (i) yield ','
    yield JSON.stringify(fileMetadata).slice(0, -1) + ',"content":'
    yield* jsonString(content)
    yield '}'
  }
  yield '],"groups":' + JSON.stringify(doc.groups) + ',"subtasks":' + JSON.stringify(doc.subtasks)
  if (doc.folders) yield ',"folders":' + JSON.stringify(doc.folders)
  yield '}}}'
}

async function* jsonString(value: string): AsyncGenerator<string> {
  yield '"'
  let offset = 0
  while (offset < value.length) {
    let end = Math.min(value.length, offset + 16384)
    if (end < value.length) {
      const last = value.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end--
    }
    yield JSON.stringify(value.slice(offset, end)).slice(1, -1)
    offset = end
  }
  yield '"'
}

async function* fileJson(
  env: Env,
  file: Testdata['files'][number],
): AsyncGenerator<string> {
  if (!file.chunks?.length) {
    yield JSON.stringify(file.content)
    return
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  yield '"'
  for (const chunk of file.chunks) {
    const obj = await env.BUCKET.get('testdata-parts/' + chunk.id)
    if (!obj) throw new Error('testdata_chunk_missing')
    const bytes = new Uint8Array(await obj.arrayBuffer())
    if (bytes.byteLength !== chunk.bytes)
      throw new Error('testdata_chunk_size_mismatch')
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      const decoded = decoder.decode(
        bytes.subarray(offset, Math.min(offset + 65536, bytes.length)),
        { stream: true },
      )
      yield JSON.stringify(decoded).slice(1, -1)
    }
  }
  yield JSON.stringify(decoder.decode()).slice(1, -1)
  yield '"'
}
