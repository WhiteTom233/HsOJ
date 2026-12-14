import { body, fail, json } from '../../core/http'
import type { Env } from '../../core/types'
import { getActor } from '../auth/routes'

type Problem = Record<string, unknown> & {
  id: string
  slug: string
  title: string
  kind: string
  statement: string
  tags_json: string
  samples_json: string
  limits_json: string
  cases_key: string
  created_by: string
  hidden_at?: number | null
  hidden_by?: string | null
  deleted_at?: number | null
  revision?: number
}
const stamp = () => new Date().toISOString()
const clean = (s: unknown, max: number) =>
  typeof s === 'string' && s.length <= max ? s : null
const normalizeCases = (value: unknown, allowPath: boolean) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 500)
    return null
  const seen = new Set<string>()
  const result: { input: string; output: string; path?: string }[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const c = item as Record<string, unknown>
    const output = c.output === undefined ? c.expected : c.output
    if (clean(c.input, 50000) === null || clean(output, 50000) === null)
      return null
    const row: { input: string; output: string; path?: string } = {
      input: c.input as string,
      output: output as string,
    }
    if (c.path !== undefined) {
      if (
        !allowPath ||
        typeof c.path !== 'string' ||
        c.path.length > 255 ||
        !c.path.toLowerCase().endsWith('.in') ||
        c.path.startsWith('/') ||
        c.path.includes('\\') ||
        c.path.includes(':') ||
        /[\x00-\x1f\x7f]/.test(c.path)
      )
        return null
      if (
        c.path.split('/').some((part) => !part || part === '.' || part === '..')
      )
        return null
      const key = c.path.toLowerCase()
      if (seen.has(key)) return null
      seen.add(key)
      row.path = c.path
    }
    result.push(row)
  }
  return result
}
const normalizeSamples = (value: unknown) => {
  if (!Array.isArray(value) || value.length > 20) return null
  const result: { input: string; output: string }[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const c = item as Record<string, unknown>
    const output = c.output === undefined ? c.expected : c.output
    if (clean(c.input, 50000) === null || clean(output, 50000) === null)
      return null
    result.push({ input: c.input as string, output: output as string })
  }
  return result
}
const view = (p: Problem, actor: Awaited<ReturnType<typeof getActor>>) => {
  const raw = JSON.parse(p.limits_json || '{}') as Record<string, unknown>
  const limits = { timeMs: raw.timeMs, memoryMb: raw.memoryMb }
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    kind: p.kind,
    statement: p.statement,
    tags: JSON.parse(p.tags_json || '[]'),
    limits,
    sampleCases: normalizeSamples(JSON.parse(p.samples_json || '[]')) || [],
    languages: p.kind === 'output-only' ? ['output-only'] : ['cpp-native'],
    canEdit: !!actor && !!actor?.isOwner,
    canModerate: !!actor?.isOwner,
    hidden: p.hidden_at != null,
    revision: Number(p.revision) || 1,
  }
}
const SEED = [
  {
    slug: 'a-plus-b',
    title: 'A + B：两数之和',
    statement: '读入两个整数，输出它们的和。',
    tags: ['入门', '算术'],
    samples: [
      { input: '2 3\n', output: '5\n' },
      { input: '-7 4\n', output: '-3\n' },
    ],
    cases: [
      { input: '2 3\n', output: '5\n' },
      { input: '-7 4\n', output: '-3\n' },
      { input: '1000000000 2000000000\n', output: '3000000000\n' },
    ],
  },
  {
    slug: 'echo-line',
    title: '原样输出一行',
    statement: '读入一行文本，并原样输出该行。',
    tags: ['入门', '字符串'],
    samples: [
      { input: 'hello\n', output: 'hello\n' },
      { input: 'Open Judge\n', output: 'Open Judge\n' },
    ],
    cases: [
      { input: 'hello\n', output: 'hello\n' },
      { input: 'Open Judge\n', output: 'Open Judge\n' },
      { input: 'spaces are preserved\n', output: 'spaces are preserved\n' },
    ],
  },
  {
    slug: 'minimum-of-three',
    title: '三个数的最小值',
    statement: '读入三个整数，输出其中最小的一个。',
    tags: ['入门', '比较'],
    samples: [{ input: '8 -2 5\n', output: '-2\n' }],
    cases: [
      { input: '8 -2 5\n', output: '-2\n' },
      { input: '4 4 9\n', output: '4\n' },
      { input: '0 -100 1\n', output: '-100\n' },
    ],
  },
  {
    slug: 'even-or-odd',
    title: '奇数还是偶数',
    statement: '读入一个整数。若它是偶数，输出 EVEN；否则输出 ODD。',
    tags: ['入门', '取模'],
    samples: [
      { input: '12\n', output: 'EVEN\n' },
      { input: '-3\n', output: 'ODD\n' },
    ],
    cases: [
      { input: '12\n', output: 'EVEN\n' },
      { input: '-3\n', output: 'ODD\n' },
      { input: '0\n', output: 'EVEN\n' },
    ],
  },
  {
    slug: 'capital-answer',
    title: '首都填空',
    kind: 'output-only',
    statement: '法国的首都是哪座城市？请直接提交城市名称。',
    tags: ['输出题', '常识'],
    samples: [{ input: '', output: 'Paris\n' }],
    cases: [{ input: '', output: 'Paris\n' }],
  },
]

/** Idempotently seeds only missing examples; full answer data stays in private R2. */
export async function seedProblems(env: Env): Promise<void> {
  const slugs = SEED.map((p) => p.slug)
  const existing = await env.DB.prepare(
    `SELECT slug FROM problems WHERE slug IN (${slugs.map(() => '?').join(',')})`,
  )
    .bind(...slugs)
    .all<{ slug: string }>()
  const have = new Set((existing.results || []).map((row) => row.slug))
  for (const p of SEED) {
    if (have.has(p.slug)) continue
    const id = `seed-${p.slug}`,
      key = `problems/${id}/cases.json`
    await env.BUCKET.put(key, JSON.stringify(p.cases), {
      httpMetadata: { contentType: 'application/json' },
    })
    try {
      await env.DB.prepare(
        'INSERT OR IGNORE INTO problems(id,slug,title,kind,statement,tags_json,samples_json,cases_key,limits_json,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
        .bind(
          id,
          p.slug,
          p.title,
          p.kind || 'program',
          p.statement,
          JSON.stringify(p.tags),
          JSON.stringify(p.samples),
          key,
          JSON.stringify({
            timeMs: 2000,
            memoryMb: 256,
            languages:
              p.kind === 'output-only' ? ['output-only'] : ['cpp-native'],
          }),
          'system',
          stamp(),
        )
        .run()
    } catch (error) {
      throw error
    }
  }
}

export async function handleProblems(
  req: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  const url = new URL(req.url)
  const actor = await getActor(req, env)
  if (path === '/api/problems' && req.method === 'GET') {
    const rawOffset = url.searchParams.get('offset')
    const rawLimit = url.searchParams.get('limit')
    const parsedOffset =
      rawOffset === null ? 0 : /^\d+$/.test(rawOffset) ? Number(rawOffset) : NaN
    const parsedLimit =
      rawLimit === null ? 20 : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN
    if (
      !Number.isSafeInteger(parsedOffset) ||
      parsedOffset < 0 ||
      !Number.isSafeInteger(parsedLimit) ||
      parsedLimit < 1
    )
      return fail(
        400,
        'invalid_pagination',
        'Offset and limit must be integers',
      )
    const offset = parsedOffset
    const limit = Math.min(50, parsedLimit)
    const q = (url.searchParams.get('q') || '').trim()
    const sort = url.searchParams.get('sort') || 'oldest'
    if (q.length > 100)
      return fail(400, 'invalid_query', 'Search text is too long')
    if (sort !== 'oldest' && sort !== 'recent')
      return fail(400, 'invalid_sort', 'Sort must be oldest or recent')
    const predicates: string[] = []
    const bindings: (string | number)[] = []
    predicates.push('deleted_at IS NULL')
    if (!actor?.isOwner) predicates.push('hidden_at IS NULL')
    const kind = url.searchParams.get('kind')
    if (kind !== null) {
      if (kind !== 'program')
        return fail(400, 'invalid_kind', 'Kind must be program')
      predicates.push('kind=?')
      bindings.push(kind)
    }
    if (q) {
      predicates.push('(slug LIKE ? OR title LIKE ? OR tags_json LIKE ?)')
      const pattern = `%${q}%`
      bindings.push(pattern, pattern, pattern)
    }
    const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : ''
    const result = await env.DB.prepare(
      `SELECT * FROM problems ${where} ORDER BY created_at ${sort === 'recent' ? 'DESC' : 'ASC'},slug LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit + 1, offset)
      .all<Problem>()
    const rows = result.results || []
    return json({
      problems: rows.slice(0, limit).map((p) => view(p, actor)),
      nextOffset: rows.length > limit ? offset + limit : null,
    })
  }
  const editMatch = path.match(/^\/api\/problems\/([a-z0-9-]{1,80})\/edit$/)
  const visibilityMatch = path.match(
    /^\/api\/problems\/([a-z0-9-]{1,80})\/visibility$/,
  )
  const deleteMatch = path.match(/^\/api\/problems\/([a-z0-9-]{1,80})\/delete$/)
  if (editMatch && (req.method === 'GET' || req.method === 'POST')) {
    const p = await env.DB.prepare(
      'SELECT * FROM problems WHERE slug=? AND deleted_at IS NULL',
    )
      .bind(editMatch[1])
      .first<Problem>()
    if (!p || p.deleted_at != null || (p.hidden_at != null && !actor?.isOwner))
      return fail(404, 'not_found', 'Problem not found')
    const mayEdit = !!actor?.isOwner
    if (!mayEdit)
      return req.method === 'GET'
        ? fail(404, 'not_found', 'Problem not found')
        : fail(
            actor ? 403 : 401,
            actor ? 'forbidden' : 'unauthenticated',
            'Problem editing is not allowed',
          )
    if (req.method === 'GET') {
      let cases: unknown[] = []
      try {
        const obj = await env.BUCKET.get(p.cases_key)
        if (!obj)
          return fail(500, 'storage_error', 'Problem data is unavailable')
        const normalized = normalizeCases(await obj.json(), true)
        if (!normalized)
          return fail(500, 'storage_error', 'Problem data is invalid')
        cases = normalized
      } catch {
        return fail(500, 'storage_error', 'Problem data is unavailable')
      }
      const refreshedActor = await getActor(req, env)
      const latest = await env.DB.prepare('SELECT * FROM problems WHERE id=?')
        .bind(p.id)
        .first<Problem>()
      if (
        !latest ||
        latest.deleted_at != null ||
        (latest.hidden_at != null && !refreshedActor?.isOwner) ||
        !refreshedActor ||
        !refreshedActor.isOwner
      )
        return fail(404, 'not_found', 'Problem not found')
      if (
        Number(latest.revision || 1) !== Number(p.revision || 1) ||
        latest.cases_key !== p.cases_key
      )
        return fail(
          409,
          'stale_problem',
          'Problem changed; reload before editing',
        )
      return json({
        problem: {
          ...view(latest, refreshedActor),
          cases,
          revision: Number(latest.revision) || 1,
        },
      })
    }
    let b: Record<string, unknown>
    try {
      b = await body(req)
    } catch {
      return fail(400, 'bad_request', 'Invalid request body')
    }
    const samples = normalizeSamples(b.samples),
      cases = normalizeCases(b.cases, true)
    const revision = Number(b.revision)
    const kind = b.kind === undefined ? p.kind : b.kind
    if (!Number.isInteger(revision) || revision !== Number(p.revision || 1))
      return fail(
        409,
        'stale_problem',
        'Problem changed; reload before editing',
      )
    if (
      !clean(b.title, 200) ||
      !clean(b.statement, 30000) ||
      !['program', 'output-only'].includes(String(kind)) ||
      !samples ||
      !cases ||
      cases.length < 1 ||
      cases.length > 500
    )
      return fail(
        400,
        'invalid_problem',
        'Problem fields or test cases are invalid',
      )
    const num = (v: unknown, fallback: number, min: number, max: number) =>
      Math.min(max, Math.max(min, Number(v) || fallback))
    const limits = {
      timeMs: num(
        (b.limits as Record<string, unknown> | undefined)?.timeMs,
        2000,
        100,
        5000,
      ),
      memoryMb: num(
        (b.limits as Record<string, unknown> | undefined)?.memoryMb,
        256,
        32,
        512,
      ),
      languages: kind === 'output-only' ? ['output-only'] : ['cpp-native'],
    }
    const newKey = `problems/${crypto.randomUUID()}/cases.json`
    const canonicalCases = cases.map(({ path, input, output }) => ({
      ...(path === undefined ? {} : { path }),
      input,
      output,
    }))
    try {
      await env.BUCKET.put(newKey, JSON.stringify(canonicalCases), {
        httpMetadata: { contentType: 'application/json' },
      })
    } catch {
      return fail(500, 'storage_error', 'Problem data could not be saved')
    }
    const refreshedActor = await getActor(req, env)
    const current = await env.DB.prepare('SELECT * FROM problems WHERE id=?')
      .bind(p.id)
      .first<Problem>()
    const stillMayEdit =
      !!current && !!refreshedActor?.isOwner && current.deleted_at == null
    if (!stillMayEdit) {
      await env.BUCKET.delete(newKey)
      return fail(404, 'not_found', 'Problem not found')
    }
    if (
      Number(current?.revision || 1) !== revision ||
      current?.cases_key !== p.cases_key
    ) {
      await env.BUCKET.delete(newKey)
      return fail(
        409,
        'stale_problem',
        'Problem changed; reload before editing',
      )
    }
    let update
    try {
      update = await env.DB.prepare(
        'UPDATE problems SET title=?,kind=?,statement=?,tags_json=?,samples_json=?,cases_key=?,limits_json=?,revision=revision+1 WHERE id=? AND revision=? AND hidden_at IS ? AND deleted_at IS NULL',
      )
        .bind(
          b.title,
          kind,
          b.statement,
          JSON.stringify(
            Array.isArray(b.tags)
              ? b.tags.filter((x) => clean(x, 60)).slice(0, 12)
              : [],
          ),
          JSON.stringify(samples),
          newKey,
          JSON.stringify(limits),
          p.id,
          revision,
          p.hidden_at ?? null,
        )
        .run()
    } catch {
      // The D1 result may be ambiguous; retain the immutable object rather than
      // risk deleting data referenced by a committed row.
      return fail(500, 'storage_error', 'Problem could not be saved')
    }
    if (!update.meta?.changes) {
      await env.BUCKET.delete(newKey)
      return fail(
        409,
        'stale_problem',
        'Problem changed; reload before editing',
      )
    }
    const updated = await env.DB.prepare('SELECT * FROM problems WHERE id=?')
      .bind(p.id)
      .first<Problem>()
    const finalActor = await getActor(req, env)
    if (
      !updated ||
      updated.deleted_at != null ||
      (updated.hidden_at != null && !finalActor?.isOwner) ||
      !finalActor ||
      !finalActor.isOwner
    )
      return fail(404, 'not_found', 'Problem not found')
    if (
      updated.cases_key !== newKey ||
      Number(updated.revision || 1) !== revision + 1
    )
      return fail(
        409,
        'stale_problem',
        'Problem changed; reload before editing',
      )
    return json({
      problem: {
        ...view(updated, finalActor),
        cases: canonicalCases,
        revision: Number(updated?.revision) || revision + 1,
      },
    })
  }
  if (visibilityMatch && req.method === 'POST') {
    if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
    if (!actor.isOwner)
      return fail(403, 'forbidden', 'Problem moderation is not allowed')
    let b: Record<string, unknown>
    try {
      b = await body(req)
    } catch {
      return fail(400, 'bad_request', 'Invalid request body')
    }
    if (typeof b.hidden !== 'boolean')
      return fail(400, 'invalid_visibility', 'Hidden must be a boolean')
    const stamp = b.hidden ? Date.now() : null
    const result = await env.DB.prepare(
      'UPDATE problems SET hidden_at=?,hidden_by=?,revision=revision+1 WHERE slug=? AND deleted_at IS NULL',
    )
      .bind(stamp, b.hidden ? actor.authId : null, visibilityMatch[1])
      .run()
    if (!result.meta?.changes)
      return fail(404, 'not_found', 'Problem not found')
    return json({ ok: true })
  }
  if (deleteMatch && req.method === 'POST') {
    if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
    if (!actor.isOwner)
      return fail(403, 'forbidden', 'Problem deletion is not allowed')
    const result = await env.DB.prepare(
      'UPDATE problems SET deleted_at=?, hidden_at=COALESCE(hidden_at,?), hidden_by=COALESCE(hidden_by,?), revision=revision+1 WHERE slug=? AND deleted_at IS NULL',
    )
      .bind(Date.now(), Date.now(), actor.authId, deleteMatch[1])
      .run()
    if (!result.meta?.changes)
      return fail(404, 'not_found', 'Problem not found')
    return json({ ok: true })
  }
  const match = path.match(/^\/api\/problems\/([a-z0-9-]{1,80})$/)
  if (match && req.method === 'GET') {
    const p = await env.DB.prepare(
      `SELECT * FROM problems WHERE slug=? AND deleted_at IS NULL ${actor?.isOwner ? '' : 'AND hidden_at IS NULL'}`,
    )
      .bind(match[1])
      .first<Problem>()
    return p
      ? json({ problem: view(p, actor) })
      : fail(404, 'not_found', 'Problem not found')
  }
  if (path !== '/api/problems' || req.method !== 'POST') return null
  if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
  let b: Record<string, unknown>
  try {
    b = await body(req)
  } catch (e) {
    const code = (e as Error).message
    return fail(code === 'too_large' ? 413 : 400, code, 'Invalid request body')
  }
  const samples = normalizeSamples(b.samples),
    cases = normalizeCases(b.cases, true),
    kind = b.kind || 'program'
  if (
    !/^[a-z0-9][a-z0-9-]{0,79}$/.test(String(b.slug || '')) ||
    b.slug === 'new' ||
    !clean(b.title, 200) ||
    !clean(b.statement, 30000) ||
    !['program', 'output-only'].includes(String(kind)) ||
    !samples ||
    !cases ||
    cases.length < 1 ||
    cases.length > 500
  )
    return fail(
      400,
      'invalid_problem',
      'Problem fields or test cases are invalid',
    )
  const id = crypto.randomUUID(),
    createdAt = stamp(),
    casesKey = `problems/${id}/cases.json`
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number(v) || fallback))
  const limits = {
    timeMs: num(
      (b.limits as Record<string, unknown> | undefined)?.timeMs,
      2000,
      100,
      5000,
    ),
    memoryMb: num(
      (b.limits as Record<string, unknown> | undefined)?.memoryMb,
      256,
      32,
      512,
    ),
    languages: kind === 'output-only' ? ['output-only'] : ['cpp-native'],
  }
  const canonicalCases = cases.map(({ path, input, output }) => ({
    ...(path === undefined ? {} : { path }),
    input,
    output,
  }))
  await env.BUCKET.put(casesKey, JSON.stringify(canonicalCases), {
    httpMetadata: { contentType: 'application/json' },
  })
  const refreshedActor = await getActor(req, env)
  if (!refreshedActor) {
    await env.BUCKET.delete(casesKey)
    return fail(401, 'unauthenticated', 'Sign in is required')
  }
  try {
    await env.DB.prepare(
      'INSERT INTO problems(id,slug,title,kind,statement,tags_json,samples_json,cases_key,limits_json,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
      .bind(
        id,
        b.slug,
        b.title,
        kind,
        b.statement,
        JSON.stringify(
          Array.isArray(b.tags)
            ? b.tags.filter((x) => clean(x, 60)).slice(0, 12)
            : [],
        ),
        JSON.stringify(samples),
        casesKey,
        JSON.stringify(limits),
        refreshedActor.authId,
        createdAt,
      )
      .run()
  } catch {
    const existing = await env.DB.prepare(
      'SELECT id FROM problems WHERE slug=?',
    )
      .bind(b.slug)
      .first<{ id: string }>()
    if (existing && existing.id !== id) {
      await env.BUCKET.delete(casesKey)
      return fail(409, 'slug_taken', 'A problem with this slug already exists')
    }
    return fail(500, 'storage_error', 'Problem could not be saved')
  }
  return json(
    {
      problem: {
        id,
        slug: b.slug,
        title: b.title,
        kind,
        statement: b.statement,
        tags: JSON.parse(
          JSON.stringify(
            Array.isArray(b.tags)
              ? b.tags.filter((x) => clean(x, 60)).slice(0, 12)
              : [],
          ),
        ),
        limits,
        sampleCases: samples,
        languages: limits.languages,
        canEdit: refreshedActor.isOwner,
        canModerate: refreshedActor.isOwner,
        hidden: false,
        revision: 1,
      },
    },
    201,
  )
}
