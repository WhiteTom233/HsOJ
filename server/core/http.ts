import type { Env } from './types'

export const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })

export const fail = (status: number, code: string, message: string): Response =>
  json({ error: { code, message } }, status)

const MAX_BODY = 1024 * 1024
export async function body(
  req: Request,
  maxBody = MAX_BODY,
): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared > maxBody) throw new Error('too_large')
  const reader = req.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBody) {
        await reader.cancel()
        throw new Error('too_large')
      }
      chunks.push(value)
    }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    const parsed: unknown = size
      ? JSON.parse(new TextDecoder().decode(bytes))
      : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('bad_json')
    return parsed as Record<string, unknown>
  } catch {
    throw new Error('bad_json')
  }
}

export function sameOriginPostGuard(req: Request): Response | null {
  if (
    (req.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase() !== 'application/json'
  )
    return fail(415, 'content_type_required', 'Send JSON with application/json')
  const origin = req.headers.get('origin')
  if (
    (origin && origin !== new URL(req.url).origin) ||
    req.headers.get('sec-fetch-site') === 'cross-site'
  )
    return fail(403, 'cross_origin', 'Cross-origin writes are not allowed')
  return null
}

export const userId = (req: Request): string => {
  const value = req.headers.get('oai-authenticated-user-id') || ''
  return value.length <= 256 && value.trim() ? value.trim() : ''
}

export async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  )
  return [...new Uint8Array(hash)]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')
}

export const isOwner = (req: Request, env: Env): boolean => {
  const uid = userId(req)
  const email = (
    req.headers.get('oai-authenticated-user-email') || ''
  ).toLowerCase()
  return (
    !!uid &&
    ((!!env.OWNER_ID && uid === env.OWNER_ID) ||
      (!!env.OWNER_EMAIL && email === env.OWNER_EMAIL.toLowerCase()))
  )
}
