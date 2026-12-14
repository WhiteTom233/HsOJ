import { body, fail, json } from '../../core/http'
import type { Env } from '../../core/types'
import type { Actor } from '../auth/routes'
import { standards, optimizations } from '../../../shared/contracts/compiler'
import {
  BATCH_PAGE_PROGRAMS,
  MAX_SOURCE_BYTES,
  withinBatchLimits,
} from '../../../shared/contracts/limits'

const uuid = () => crypto.randomUUID()
const PAGE_BYTES = 10 * 1024 * 1024

type Problem = {
  id: string
  label: string
  slug: string
  title: string
  cases_key: string
  limits_json: string
  position: number
}
type Existing = {
  user_id: string
  name: string
  name_key: string
  problem_id: string
  path_key: string
}

export async function handleAppend(
  req: Request,
  env: Env,
  actor: Actor | null,
  id: string,
): Promise<Response> {
  if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
  const batch = await env.DB.prepare(
    'SELECT id,created_by,status,uploading,entrant_count,test_count FROM batches WHERE id=?',
  )
    .bind(id)
    .first<Record<string, unknown>>()
  if (!batch || (!actor.isOwner && batch.created_by !== actor.userId))
    return fail(404, 'not_found', 'Batch not found')
  if (batch.status !== 'queued' || Number(batch.uploading) !== 1)
    return fail(409, 'upload_closed', 'Batch upload is closed')
  let input: Record<string, unknown>
  try {
    input = await body(req, PAGE_BYTES)
  } catch {
    return fail(400, 'invalid_body', 'Invalid or oversized JSON page')
  }
  if (
    !Array.isArray(input.programs) ||
    input.programs.length < 1 ||
    input.programs.length > BATCH_PAGE_PROGRAMS
  )
    return fail(400, 'invalid_programs', 'A page must contain 1–50 programs')
  const selected = input.programs as unknown[],
    problems =
      (
        await env.DB.prepare(
          'SELECT problem_id AS id,label,slug,title,cases_key,limits_json,position FROM batch_problems WHERE batch_id=?',
        )
          .bind(id)
          .all<Problem>()
      ).results || []
  const aliases = new Map(
    problems.map((p) => [p.label.normalize('NFKC').toLocaleLowerCase(), p]),
  )
  const pageKeys = input.programs.map((x) => {
    const o =
      x && typeof x === 'object' && !Array.isArray(x)
        ? (x as Record<string, unknown>)
        : {}
    return {
      name: typeof o.name === 'string' ? o.name.trim() : '',
      label: typeof o.label === 'string' ? o.label.trim() : '',
      path: typeof o.path === 'string' ? o.path : '',
    }
  })
  const names = pageKeys.map((k) =>
    k.name.normalize('NFKC').toLocaleLowerCase(),
  )
  const existing =
    (
      await env.DB.prepare(
        'SELECT e.user_id,e.name,e.name_key,bp.problem_id,bp.path_key FROM batch_entrants e LEFT JOIN batch_programs bp ON bp.batch_id=e.batch_id AND bp.entrant_id=e.user_id WHERE e.batch_id=? AND e.name_key IN (SELECT value FROM json_each(?))',
      )
        .bind(id, JSON.stringify(names))
        .all<Existing>()
    ).results || []
  const knownNames = new Map<string, string>(),
    cells = new Set<string>(),
    paths = new Set<string>()
  for (const e of existing) {
    knownNames.set(e.name_key, e.user_id)
    if (e.problem_id) cells.add(`${e.user_id}\0${e.problem_id}`)
  }
  const pathKeys = pageKeys.map((k) =>
    k.path.normalize('NFKC').toLocaleLowerCase(),
  )
  const priorPaths =
    (
      await env.DB.prepare(
        'SELECT path_key FROM batch_programs WHERE batch_id=? AND path_key IN (SELECT value FROM json_each(?))',
      )
        .bind(id, JSON.stringify(pathKeys))
        .all<{ path_key: string }>()
    ).results || []
  for (const row of priorPaths) paths.add(row.path_key)
  const seenPage = new Set<string>(),
    newNames = new Map<string, { user_id: string; name: string }>(),
    adds: {
      name: string
      label: string
      source: string
      path: string
      problem: Problem
      uid: string
      pid: string
      sid: string
      key: string
    }[] = []
  for (let i = 0; i < selected.length; i++) {
    const raw = selected[i],
      o =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {},
      meta = pageKeys[i]
    const source = typeof o.source === 'string' ? o.source : null,
      problem = aliases.get(meta.label.normalize('NFKC').toLocaleLowerCase()),
      nk = meta.name.normalize('NFKC').toLocaleLowerCase(),
      fk = meta.path.normalize('NFKC').toLocaleLowerCase()
    const parts = meta.path.split('/'),
      base = parts.at(-1)?.replace(/\.cpp$/i, '') || ''
    const safe =
      meta.path.length <= 500 &&
      !meta.path.startsWith('/') &&
      !/^[a-z]:/i.test(meta.path) &&
      !/[\\\0\x00-\x1f\x7f]/.test(meta.path) &&
      parts.every((x) => x !== '' && x !== '.' && x !== '..') &&
      /\.cpp$/i.test(meta.path) &&
      /^[\p{L}\p{N}_. ()-]{1,64}$/u.test(base) &&
      !['.', '..'].includes(base)
    if (
      !meta.name ||
      meta.name.length > 100 ||
      !problem ||
      source === null ||
      !safe
    )
      return fail(
        400,
        'invalid_programs',
        'Program, problem alias, source, or relative .cpp path is invalid',
      )
    if (new TextEncoder().encode(source).byteLength > MAX_SOURCE_BYTES)
      return fail(
        400,
        'source_too_large',
        'Each C++ source must be 100 KiB or smaller',
      )
    if (paths.has(fk) || seenPage.has(fk))
      return fail(
        400,
        'duplicate_program',
        'File paths must be unique across the batch',
      )
    paths.add(fk)
    seenPage.add(fk)
    let person = knownNames.get(nk),
      fresh = newNames.get(nk)
    if (!person && !fresh) {
      fresh = { user_id: `batch:${id}:${uuid()}`, name: meta.name }
      newNames.set(nk, fresh)
    }
    person = person || fresh!.user_id
    const cell = `${person}\0${problem.id}`
    if (cells.has(cell))
      return fail(
        400,
        'duplicate_program',
        'Each player may submit one program per problem',
      )
    cells.add(cell)
    adds.push({
      name: meta.name,
      label: problem.label,
      source,
      path: meta.path,
      problem,
      uid: person,
      pid: uuid(),
      sid: uuid(),
      key: `batches/${id}/sources/${uuid()}.cpp`,
    })
  }
  const addTests = adds.reduce(
    (n, x) =>
      n +
      (Number(
        (JSON.parse(x.problem.limits_json || '{}') as Record<string, unknown>)
          .caseCount,
      ) || 0),
    0,
  )
  const entrants = Number(batch.entrant_count || 0) + newNames.size,
    tests = Number(batch.test_count || 0) + addTests
  if (!withinBatchLimits(entrants, tests))
    return fail(400, 'batch_limit', 'Batch entrant or test limit exceeded')
  const objects: string[] = []
  try {
    for (const a of adds) {
      objects.push(a.key)
      await env.BUCKET.put(a.key, a.source, {
        httpMetadata: { contentType: 'text/plain; charset=utf-8' },
      })
    }
    const now = Date.now(),
      stmts = [
        env.DB.prepare(
          "UPDATE batches SET uploading=?,entrant_count=?,test_count=?,updated_at=? WHERE id=? AND uploading=1 AND status='queued' AND test_count=? AND entrant_count=? AND NOT EXISTS(SELECT 1 FROM batch_problems bp JOIN problems p ON p.id=bp.problem_id WHERE bp.batch_id=batches.id AND bp.cases_key!=p.cases_key)",
        ).bind(
          input.more === true ? 1 : 0,
          entrants,
          tests,
          now,
          id,
          Number(batch.test_count || 0),
          Number(batch.entrant_count || 0),
        ),
      ]
    stmts.push(
      env.DB.prepare(
        "SELECT CASE WHEN changes()=0 THEN json('invalid') ELSE 1 END",
      ),
    )
    for (const [nk, n] of newNames)
      stmts.push(
        env.DB.prepare(
          'INSERT INTO batch_entrants(batch_id,user_id,name,name_key) VALUES(?,?,?,?)',
        ).bind(id, n.user_id, n.name, nk),
      )
    for (const a of adds) {
      const limits = JSON.parse(a.problem.limits_json || '{}') as Record<
        string,
        unknown
      >
      stmts.push(
        env.DB.prepare(
          'INSERT INTO submissions(id,user_id,problem_id,language,source_key,status,created_at,updated_at,standard,optimization,scope,batch_id,cases_key,limits_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).bind(
          a.sid,
          a.uid,
          a.problem.id,
          'cpp-native',
          a.key,
          'queued',
          new Date(now).toISOString(),
          new Date(now).toISOString(),
          standards.at(-1)!,
          optimizations.at(-1)!,
          'batch',
          id,
          a.problem.cases_key,
          JSON.stringify({ ...limits, languages: ['cpp-native'] }),
        ),
      )
      stmts.push(
        env.DB.prepare(
          'INSERT INTO batch_programs(id,batch_id,entrant_id,problem_id,source_key,path,path_key,submission_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        ).bind(
          a.pid,
          id,
          a.uid,
          a.problem.id,
          a.key,
          a.path,
          a.path.normalize('NFKC').toLocaleLowerCase(),
          a.sid,
          now,
        ),
      )
    }
    await env.DB.batch(stmts)
  } catch {
    const committed = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM batch_programs WHERE batch_id=? AND source_key IN (SELECT value FROM json_each(?))',
    )
      .bind(id, JSON.stringify(objects))
      .first<{ n: number }>()
    if (Number(committed?.n || 0) !== objects.length)
      await Promise.allSettled(objects.map((key) => env.BUCKET.delete(key)))
    else return json({ batch: { id } })
    return fail(409, 'append_conflict', 'Batch page could not be appended')
  }
  return json({ batch: { id } })
}
