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
  const tests = doc.groups.flatMap((group) => group.cases)
  for (let i = 0; i < tests.length; i++) {
    const test = tests[i],
      input = files.get(test.input),
      expected = files.get(test.output)
    if (!input || !expected) throw new Error('testdata_file_missing')
    if (i) yield ','
    yield '{"input":'
    yield* fileJson(env, input)
    yield ',"expected":'
    yield* fileJson(env, expected)
    yield '}'
  }
  yield ']}}'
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
    const obj = await env.BUCKET.get(`testdata-parts/${chunk.id}`)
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
