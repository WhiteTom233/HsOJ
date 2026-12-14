import { body, fail, json, sameOriginPostGuard } from '../../core/http'
import type { Env } from '../../core/types'
import { getActor } from '../auth/routes'
import type { Testdata } from '../../../shared/contracts/testdata'
import { MAX_CHUNK_BYTES } from '../../../shared/contracts/limits'

export function partList(doc: Testdata): string {
  const parts = new Map<string, number>()
  for (const file of doc.files) {
    for (const chunk of file.chunks || []) {
      const known = parts.get(chunk.id)
      if (known !== undefined && known !== chunk.bytes)
        throw new Error('inconsistent_chunk_bytes')
      parts.set(chunk.id, chunk.bytes)
    }
  }
  return JSON.stringify([...parts].map(([id, bytes]) => ({ id, bytes })))
}

export const claimCondition = `NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN testdata_parts d ON d.id=json_extract(j.value,'$.id') WHERE d.id IS NULL OR d.bytes!=json_extract(j.value,'$.bytes') OR NOT ((d.problem_id IS NULL AND d.owner_id=?) OR COALESCE(d.problem_id,'')=?))`

export function attachParts(
  env: Env,
  parts: string,
  problemId: string,
  casesKey: string,
) {
  return env.DB.prepare(
    `UPDATE testdata_parts SET problem_id=? WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND EXISTS(SELECT 1 FROM problems WHERE id=? AND cases_key=?)`,
  ).bind(problemId, parts, problemId, casesKey)
}

const stamp = () => new Date().toISOString()

// Opportunistically remove only unclaimed uploads that have expired. Small pages
// keep an ordinary upload request from generating a large D1/R2 operation.
async function purgeOld(env: Env): Promise<void> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const rows = await env.DB.prepare(
    'SELECT id FROM testdata_parts WHERE problem_id IS NULL AND created_at<? ORDER BY created_at LIMIT 20',
  )
    .bind(cutoff)
    .all<{ id: string }>()
  for (const row of rows.results || []) {
    const deleted = await env.DB.prepare(
      'DELETE FROM testdata_parts WHERE id=? AND problem_id IS NULL AND created_at<?',
    )
      .bind(row.id, cutoff)
      .run()
    if (deleted.meta?.changes)
      await env.BUCKET.delete(`testdata-parts/${row.id}`)
  }
}

export async function handleProblemData(
  req: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path === '/api/problem-data' && req.method === 'POST') {
    const originError = sameOriginPostGuard(req)
    if (originError) return originError
    const actor = await getActor(req, env)
    if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
    try {
      await purgeOld(env)
    } catch {
      /* cleanup is opportunistic */
    }
    let b: Record<string, unknown>
    try {
      b = await body(req, 6 * 1024 * 1024)
    } catch (e) {
      const code = (e as Error).message
      return fail(
        code === 'too_large' ? 413 : 400,
        code,
        'Invalid request body',
      )
    }
    if (
      Object.keys(b).length !== 1 ||
      typeof b.data !== 'string' ||
      !b.data.length ||
      b.data.length > Math.ceil(MAX_CHUNK_BYTES / 3) * 4
    )
      return fail(400, 'invalid_chunk', 'Chunk data must be base64 encoded')
    let binary: string
    try {
      binary = atob(b.data)
    } catch {
      return fail(400, 'invalid_chunk', 'Chunk data must be valid base64')
    }
    if (
      !binary.length ||
      binary.length > MAX_CHUNK_BYTES ||
      btoa(binary) !== b.data
    )
      return fail(
        400,
        'invalid_chunk',
        'Chunk size must be between 1 byte and 4 MiB',
      )
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const id = crypto.randomUUID()
    try {
      await env.BUCKET.put(`testdata-parts/${id}`, bytes, {
        httpMetadata: { contentType: 'application/octet-stream' },
      })
      await env.DB.prepare(
        'INSERT INTO testdata_parts(id,owner_id,problem_id,bytes,created_at) VALUES(?,?,NULL,?,?)',
      )
        .bind(id, actor.authId, bytes.byteLength, stamp())
        .run()
    } catch {
      await env.BUCKET.delete(`testdata-parts/${id}`)
      return fail(500, 'storage_error', 'Chunk could not be saved')
    }
    return json({ id, bytes: bytes.byteLength }, 201)
  }
  const match = path.match(/^\/api\/problem-data\/([0-9a-f-]{36})$/i)
  if (match && req.method === 'GET') {
    const actor = await getActor(req, env)
    if (!actor) return fail(404, 'not_found', 'Problem data not found')
    const row = await env.DB.prepare(
      'SELECT d.id,d.bytes FROM testdata_parts d JOIN problems p ON p.id=d.problem_id WHERE d.id=? AND p.deleted_at IS NULL AND (?=1 OR p.created_by=?)',
    )
      .bind(match[1], actor.isOwner ? 1 : 0, actor.authId)
      .first<{ id: string; bytes: number }>()
    if (!row) return fail(404, 'not_found', 'Problem data not found')
    const object = await env.BUCKET.get(`testdata-parts/${row.id}`)
    if (!object || object.size !== row.bytes)
      return fail(404, 'not_found', 'Problem data not found')
    return new Response(object.body, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(row.bytes),
        'cache-control': 'no-store',
      },
    })
  }
  return null
}
