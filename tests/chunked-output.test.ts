import { describe, expect, it } from 'vitest'
import { matchesChunkedText } from '../server/modules/problems/read-data'

function env(parts: Record<string, string>) {
  return {
    BUCKET: {
      get: async (key: string) => {
        const value = parts[key.replace('testdata-parts/', '')]
        return value === undefined
          ? null
          : { arrayBuffer: async () => new TextEncoder().encode(value).buffer }
      },
    },
  } as never
}

async function compare(actual: string[], answer: string) {
  const chunks = actual.map((value, i) => ({
    id: String(i),
    bytes: new TextEncoder().encode(value).length,
  }))
  return matchesChunkedText(
    env(Object.fromEntries(actual.map((v, i) => [String(i), v]))),
    { content: '', chunks },
    answer,
  )
}

describe('matchesChunkedText', () => {
  it('preserves multiple lines and blank lines', async () => {
    expect(await compare(['a\n\n', 'b'], 'a\n\nb')).toBe(true)
    expect(await compare(['ab'], 'a\nb')).toBe(false)
  })
  it('compares tabs, ignores trailing spaces and tabs per line', async () => {
    expect(await compare(['a\t\n b \t\n'], 'a\n b')).toBe(true)
    expect(await compare(['a  b'], 'a b')).toBe(false)
  })
  it('decodes emoji split across UTF-8 chunk boundaries', async () => {
    const bytes = new TextEncoder().encode('x😀y')
    const pieces = [bytes.slice(0, 3), bytes.slice(3, 4), bytes.slice(4)]
    const parts = Object.fromEntries(
      pieces.map((piece, i) => [String(i), new TextDecoder().decode(piece)]),
    )
    const fileChunks = pieces.map((piece, i) => ({
      id: String(i),
      bytes: piece.length,
    }))
    const bucket = {
      get: async (key: string) => {
        const value = parts[key.replace('testdata-parts/', '')]
        return value === undefined
          ? null
          : { arrayBuffer: async () => new TextEncoder().encode(value).buffer }
      },
    }
    // Build byte-preserving objects because some pieces are not standalone UTF-8.
    bucket.get = async (key: string) => {
      const i = Number(key.replace('testdata-parts/', ''))
      return { arrayBuffer: async () => pieces[i].buffer }
    }
    expect(
      await matchesChunkedText(
        { BUCKET: bucket } as never,
        { content: '', chunks: fileChunks },
        'x😀y',
      ),
    ).toBe(true)
  })
  it('detects mismatches and ignores trailing whitespace', async () => {
    expect(await compare(['hello\n'], 'hello')).toBe(true)
    expect(await compare(['hello\nworld'], 'hello\nthere')).toBe(false)
  })
})
