import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareTestdata, testdataFileBlob } from './testdata-transfer'
import type { Testdata } from '../../shared/contracts/testdata'
const doc = (files: Testdata['files']): Testdata => ({
  files,
  groups: [],
  subtasks: false,
})
describe('testdata transfer', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('uploads bounded chunks, downloads in order, and reuses chunks', async () => {
    const payload = new Blob([new Uint8Array(4 * 1024 * 1024 + 123).fill(65)])
    const stored = new Map<string, Blob>()
    let sequence = 0
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { data: string }
          const raw = atob(body.data)
          const blob = new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))])
          const id = `chunk-${++sequence}`
          stored.set(id, blob)
          return new Response(JSON.stringify({ id, bytes: blob.size }), {
            status: 200,
          })
        }
        const id = decodeURIComponent(String(input).split('/').at(-1)!)
        return new Response(stored.get(id), { status: 200 })
      },
    )
    vi.stubGlobal('fetch', fetchMock)
    const prepared = await prepareTestdata(
      doc([{ path: 'big.in', content: '', localBlob: payload }]),
    )
    expect(prepared.files[0].content).toBe('')
    expect(prepared.files[0].chunks?.map((c) => c.bytes)).toEqual([
      4 * 1024 * 1024,
      123,
    ])
    expect(
      fetchMock.mock.calls.filter((call) => call[1]?.method === 'POST'),
    ).toHaveLength(2)
    const rebuilt = await testdataFileBlob(prepared.files[0])
    expect(rebuilt.size).toBe(payload.size)
    expect(await rebuilt.text() === await payload.text()).toBe(true)
    await prepareTestdata(prepared)
    expect(
      fetchMock.mock.calls.filter((call) => call[1]?.method === 'POST'),
    ).toHaveLength(2)
  })
  it('keeps small text inline', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const result = await prepareTestdata(
      doc([{ path: 'a.in', content: 'small' }]),
    )
    expect(result.files[0].content).toBe('small')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
