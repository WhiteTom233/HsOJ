import { body, fail, json } from '../../core/http'
import type { Env } from '../../core/types'
import { getActor } from '../auth/routes'
import {
  attachParts,
  claimCondition,
  handleProblemData,
  partList,
} from './chunks'
import { parseFileIO } from '../../../shared/contracts/file-io'
import {
  fromLegacyCases,
  testdataFileBytes,
  readTestdata,
  validateTestdata,
} from '../../../shared/contracts/testdata'

type Problem = Record<string, unknown> & {
  id: string
  slug: string
  title: string
  kind: string
  statement: string
  tags_json: string
  limits_json: string
  cases_key: string
  created_by: string
  deleted_at?: number | null
  revision?: number
}
const stamp = () => new Date().toISOString()
const clean = (s: unknown, max: number) =>
  typeof s === 'string' && s.length <= max ? s : null
const normalizeSamples = (
  value: unknown,
): { input: string; output: string }[] =>
  Array.isArray(value)
    ? value
        .flatMap((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item))
            return []
          const row = item as Record<string, unknown>
          const output = row.output ?? row.expected
          return typeof row.input === 'string' && typeof output === 'string'
            ? [{ input: row.input, output }]
            : []
        })
        .slice(0, 20)
    : []
const hasUnsupportedFields = (b: Record<string, unknown>, allowed: string[]) =>
  Object.keys(b).some((key) => !allowed.includes(key))
const canEdit = (p: Problem, actor: Awaited<ReturnType<typeof getActor>>) =>
  !!actor && (actor.isOwner || p.created_by === actor.authId)
const view = (p: Problem, actor: Awaited<ReturnType<typeof getActor>>) => {
  const raw = JSON.parse(p.limits_json || '{}') as Record<string, unknown>
  const limits = {
    timeMs: raw.timeMs,
    memoryMb: raw.memoryMb,
    caseCount: raw.caseCount,
  }
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    kind: p.kind,
    statement: p.statement,
    tags: JSON.parse(p.tags_json || '[]'),
    limits,
    languages: p.kind === 'output-only' ? ['output-only'] : ['cpp-native'],
    canEdit: canEdit(p, actor),
    hasTestdata: raw.hasTestdata !== false,
    ...(raw.fileIO ? { fileIO: parseFileIO(raw.fileIO) } : {}),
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
  const contentDone = await env.DB.prepare(
    "SELECT key FROM data_migrations WHERE key='problem-markdown-samples'",
  ).first()
  if (!contentDone) {
    const rows = await env.DB.prepare(
      'SELECT id,statement,samples_json,cases_key FROM problems',
    ).all<{
      id: string
      statement: string
      samples_json: string
      cases_key: string
    }>()
    for (const row of rows.results || []) {
      const legacySamples = row.samples_json || '[]'
      const samples = normalizeSamples(JSON.parse(legacySamples))
      if (samples.length) {
        const markdown = `\n\n## 示例\n\n${samples.map((s) => `输入：\n\n\`\`\`text\n${s.input.replace(/\n$/, '')}\n\`\`\`\n\n输出：\n\n\`\`\`text\n${s.output.replace(/\n$/, '')}\n\`\`\``).join('\n\n')}`
        await env.DB.prepare(
          "UPDATE problems SET statement=statement||?,samples_json='[]' WHERE id=? AND samples_json=?",
        )
          .bind(markdown, row.id, legacySamples)
          .run()
      } else {
        await env.DB.prepare(
          "UPDATE problems SET samples_json='[]' WHERE id=? AND samples_json=?",
        )
          .bind(row.id, legacySamples)
          .run()
      }
    }
    await env.DB.prepare(
      "INSERT OR IGNORE INTO data_migrations(key,applied_at) VALUES('problem-markdown-samples',?)",
    )
      .bind(Date.now())
      .run()
  }
  const initialized = await env.DB.prepare(
    "SELECT key FROM data_migrations WHERE key='problem-seed-bootstrap'",
  ).first()
  if (initialized) return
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
    const testdata = fromLegacyCases(p.cases)
    await env.BUCKET.put(key, JSON.stringify(testdata), {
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
          `${p.statement}\n\n## 示例\n\n${p.samples.map((s) => `输入：\n\n\`\`\`text\n${s.input.replace(/\n$/, '')}\n\`\`\`\n\n输出：\n\n\`\`\`text\n${s.output.replace(/\n$/, '')}\n\`\`\``).join('\n\n')}`,
          JSON.stringify(p.tags),
          '[]',
          key,
          JSON.stringify({
            timeMs: 2000,
            memoryMb: 256,
            caseCount: p.cases.length,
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
  await env.DB.prepare(
    "INSERT OR IGNORE INTO data_migrations(key,applied_at) VALUES('problem-seed-bootstrap',?)",
  )
    .bind(Date.now())
    .run()
}

export async function handleProblems(
  req: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  const chunkResponse = await handleProblemData(req, env, path)
  if (chunkResponse) return chunkResponse
  if (/^\/api\/problems\/[a-z0-9-]{1,80}\/edit$/.test(path))
    await seedProblems(env)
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
  const deleteMatch = path.match(/^\/api\/problems\/([a-z0-9-]{1,80})\/delete$/)
  if (editMatch && (req.method === 'GET' || req.method === 'POST')) {
    const p = await env.DB.prepare(
      'SELECT * FROM problems WHERE slug=? AND deleted_at IS NULL',
    )
      .bind(editMatch[1])
      .first<Problem>()
    if (!p || p.deleted_at != null)
      return fail(404, 'not_found', 'Problem not found')
    const mayEdit = canEdit(p, actor)
    if (!mayEdit)
      return req.method === 'GET'
        ? fail(404, 'not_found', 'Problem not found')
        : fail(
            actor ? 403 : 401,
            actor ? 'forbidden' : 'unauthenticated',
            'Problem editing is not allowed',
          )
    if (req.method === 'GET') {
      let cases: unknown
      try {
        const obj = await env.BUCKET.get(p.cases_key)
        if (!obj)
          return fail(500, 'storage_error', 'Problem data is unavailable')
        cases = readTestdata(await obj.json())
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
        !canEdit(latest, refreshedActor)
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
          testdata: cases,
          revision: Number(latest.revision) || 1,
        },
      })
    }
    let b: Record<string, unknown>
    try {
      b = await body(req, 18 * 1024 * 1024)
    } catch (e) {
      const code = (e as Error).message
      return fail(
        code === 'too_large' ? 413 : 400,
        code,
        'Invalid request body',
      )
    }
    const testdataError = validateTestdata(b.testdata)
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
      testdataError ||
      hasUnsupportedFields(b, [
        'slug',
        'title',
        'statement',
        'tags',
        'kind',
        'limits',
        'revision',
        'testdata',
        'fileIO',
      ]) ||
      (b.slug !== undefined && b.slug !== p.slug)
    )
      return fail(
        400,
        'invalid_problem',
        'Problem fields or test cases are invalid',
      )
    const num = (v: unknown, fallback: number, min: number, max: number) =>
      Math.min(max, Math.max(min, Number(v) || fallback))
    const canonicalTestdata = readTestdata(b.testdata)
    let parts: string
    try {
      parts = partList(canonicalTestdata)
    } catch {
      return fail(400, 'invalid_problem', 'Problem chunk references conflict')
    }
    const fileIO = b.fileIO === undefined ? null : parseFileIO(b.fileIO)
    if (b.fileIO !== undefined && (kind === 'output-only' || !fileIO))
      return fail(400, 'invalid_problem', 'File I/O configuration is invalid')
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
      hasTestdata: canonicalTestdata.groups.some((g) => g.cases.length > 0),
      ...(fileIO ? { fileIO } : {}),
      testdataBytes: canonicalTestdata.files.reduce(
        (total, file) => total + testdataFileBytes(file),
        0,
      ),
      caseCount: canonicalTestdata.groups.reduce(
        (n, g) => n + g.cases.length,
        0,
      ),
    }
    const newKey = `problems/${crypto.randomUUID()}/cases.json`
    try {
      await env.BUCKET.put(newKey, JSON.stringify(canonicalTestdata), {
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
      !!current &&
      canEdit(current, refreshedActor) &&
      current.deleted_at == null
    if (!stillMayEdit || !refreshedActor) {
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
    if (parts !== '[]') {
      const claim = await env.DB.prepare(`SELECT ${claimCondition} AS valid`)
        .bind(parts, refreshedActor.authId, p.id)
        .first<{ valid: number }>()
      if (!claim?.valid) {
        await env.BUCKET.delete(newKey)
        return fail(400, 'invalid_problem', 'Problem chunk references conflict')
      }
    }
    let update
    try {
      const statements = [
        env.DB.prepare(
          `UPDATE problems SET title=?,kind=?,statement=?,tags_json=?,cases_key=?,limits_json=?,revision=revision+1 WHERE id=? AND revision=? AND deleted_at IS NULL AND ${claimCondition}`,
        ).bind(
          b.title,
          kind,
          b.statement,
          JSON.stringify(
            Array.isArray(b.tags)
              ? b.tags.filter((x) => clean(x, 60)).slice(0, 12)
              : [],
          ),
          newKey,
          JSON.stringify(limits),
          p.id,
          revision,
          parts,
          refreshedActor.authId,
          p.id,
        ),
        env.DB.prepare(
          "UPDATE submissions SET cases_key=?,limits_json=?,status=CASE WHEN status='running' THEN 'queued' ELSE status END,attempts=CASE WHEN status='running' THEN MAX(0,attempts-1) ELSE attempts END,node_id=NULL,lease_until=NULL,lease_token=NULL WHERE problem_id=? AND status IN ('queued','running') AND EXISTS(SELECT 1 FROM problems WHERE id=? AND cases_key=? AND revision=?)",
        ).bind(
          newKey,
          JSON.stringify(limits),
          p.id,
          p.id,
          newKey,
          revision + 1,
        ),
        env.DB.prepare(
          'UPDATE batch_problems SET cases_key=?,limits_json=? WHERE problem_id=? AND EXISTS(SELECT 1 FROM problems WHERE id=? AND cases_key=? AND revision=?)',
        ).bind(
          newKey,
          JSON.stringify(limits),
          p.id,
          p.id,
          newKey,
          revision + 1,
        ),
      ]
      statements.push(attachParts(env, parts, p.id, newKey))
      if (!limits.hasTestdata)
        statements.push(
          env.DB.prepare(
            "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json='{}',updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE problem_id=? AND status IN ('queued','running') AND EXISTS(SELECT 1 FROM problems WHERE id=? AND cases_key=? AND revision=?)",
          ).bind(stamp(), p.id, p.id, newKey, revision + 1),
        )
      const result = await env.DB.batch(statements)
      update = result[0]
    } catch {
      const possiblyCommitted = await env.DB.prepare(
        'SELECT cases_key FROM problems WHERE id=?',
      )
        .bind(p.id)
        .first<{ cases_key: string }>()
      if (possiblyCommitted?.cases_key !== newKey)
        await env.BUCKET.delete(newKey)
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
    await env.BUCKET.delete(p.cases_key)
    const updated = await env.DB.prepare('SELECT * FROM problems WHERE id=?')
      .bind(p.id)
      .first<Problem>()
    const finalActor = await getActor(req, env)
    if (!updated || updated.deleted_at != null || !canEdit(updated, finalActor))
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
    const deletedParts = await env.DB.prepare(
      "DELETE FROM testdata_parts WHERE problem_id=? AND id NOT IN(SELECT json_extract(value,'$.id') FROM json_each(?)) AND EXISTS(SELECT 1 FROM problems WHERE id=? AND cases_key=?) RETURNING id",
    )
      .bind(p.id, parts, p.id, newKey)
      .all<{ id: string }>()
    for (const part of deletedParts.results || [])
      await env.BUCKET.delete(`testdata-parts/${part.id}`)
    return json({
      problem: {
        ...view(updated, finalActor),
        revision: Number(updated?.revision) || revision + 1,
      },
    })
  }
  if (deleteMatch && req.method === 'POST') {
    if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
    if (!actor.isOwner)
      return fail(403, 'forbidden', 'Problem deletion is not allowed')
    const target = await env.DB.prepare(
      'SELECT id,cases_key FROM problems WHERE slug=?',
    )
      .bind(deleteMatch[1])
      .first<{ id: string; cases_key: string }>()
    if (!target) return fail(404, 'not_found', 'Problem not found')
    const id = target.id
    const problemParts = await env.DB.prepare(
      'SELECT id FROM testdata_parts WHERE problem_id=?',
    )
      .bind(id)
      .all<{ id: string }>()
    const ownedObjects = await env.DB.prepare(
      'SELECT source_key FROM submissions WHERE problem_id=?',
    )
      .bind(id)
      .all<{ source_key: string }>()
    const affectedBatches = await env.DB.prepare(
      'SELECT batch_id FROM batch_problems WHERE problem_id=?',
    )
      .bind(id)
      .all<{ batch_id: string }>()
    try {
      const statements = [
        env.DB.prepare('DELETE FROM batch_programs WHERE problem_id=?').bind(
          id,
        ),
        env.DB.prepare('DELETE FROM batch_problems WHERE problem_id=?').bind(
          id,
        ),
        env.DB.prepare('DELETE FROM submissions WHERE problem_id=?').bind(id),
        env.DB.prepare('DELETE FROM problems WHERE id=?').bind(id),
      ]
      for (const batch of affectedBatches.results || [])
        statements.push(
          env.DB.prepare(
            'DELETE FROM batches WHERE id=? AND NOT EXISTS(SELECT 1 FROM batch_problems WHERE batch_id=?)',
          ).bind(batch.batch_id, batch.batch_id),
        )
      await env.DB.batch(statements)
      await env.BUCKET.delete(target.cases_key)
      for (const part of problemParts.results || [])
        await env.BUCKET.delete(`testdata-parts/${part.id}`)
      for (const row of ownedObjects.results || [])
        await env.BUCKET.delete(row.source_key)
    } catch {
      return fail(500, 'storage_error', 'Problem could not be deleted')
    }
    return json({ ok: true })
  }
  const match = path.match(/^\/api\/problems\/([a-z0-9-]{1,80})$/)
  if (match && req.method === 'GET') {
    const p = await env.DB.prepare(
      'SELECT * FROM problems WHERE slug=? AND deleted_at IS NULL',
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
    b = await body(req, 18 * 1024 * 1024)
  } catch (e) {
    const code = (e as Error).message
    return fail(code === 'too_large' ? 413 : 400, code, 'Invalid request body')
  }
  const kind = b.kind || 'program'
  const testdataError = validateTestdata(b.testdata)
  if (
    !/^[a-z0-9][a-z0-9-]{0,79}$/.test(String(b.slug || '')) ||
    b.slug === 'new' ||
    !clean(b.title, 200) ||
    !clean(b.statement, 30000) ||
    !['program', 'output-only'].includes(String(kind)) ||
    testdataError ||
    hasUnsupportedFields(b, [
      'slug',
      'title',
      'statement',
      'tags',
      'kind',
      'limits',
      'testdata',
      'fileIO',
    ])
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
  const canonicalTestdata = readTestdata(b.testdata)
  let parts: string
  try {
    parts = partList(canonicalTestdata)
  } catch {
    return fail(400, 'invalid_problem', 'Problem chunk references conflict')
  }
  const fileIO = b.fileIO === undefined ? null : parseFileIO(b.fileIO)
  if (b.fileIO !== undefined && (kind === 'output-only' || !fileIO))
    return fail(400, 'invalid_problem', 'File I/O configuration is invalid')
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
    hasTestdata: canonicalTestdata.groups.some((g) => g.cases.length > 0),
    ...(fileIO ? { fileIO } : {}),
    testdataBytes: canonicalTestdata.files.reduce(
      (total, file) => total + testdataFileBytes(file),
      0,
    ),
    caseCount: canonicalTestdata.groups.reduce((n, g) => n + g.cases.length, 0),
  }
  await env.BUCKET.put(casesKey, JSON.stringify(canonicalTestdata), {
    httpMetadata: { contentType: 'application/json' },
  })
  const refreshedActor = await getActor(req, env)
  if (!refreshedActor) {
    await env.BUCKET.delete(casesKey)
    return fail(401, 'unauthenticated', 'Sign in is required')
  }
  try {
    const inserted = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO problems(id,slug,title,kind,statement,tags_json,samples_json,cases_key,limits_json,created_by,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${claimCondition}`,
      ).bind(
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
        '[]',
        casesKey,
        JSON.stringify(limits),
        refreshedActor.authId,
        createdAt,
        parts,
        refreshedActor.authId,
        id,
      ),
      attachParts(env, parts, id, casesKey),
    ])
    if (!inserted[0]?.meta?.changes) {
      await env.BUCKET.delete(casesKey)
      return fail(
        409,
        'invalid_chunk_reference',
        'One or more chunks are unavailable',
      )
    }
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
        limits: { timeMs: limits.timeMs, memoryMb: limits.memoryMb },
        hasTestdata: limits.hasTestdata,
        ...(limits.fileIO ? { fileIO: limits.fileIO } : {}),
        caseCount: limits.caseCount,
        languages: limits.languages,
        canEdit: true,
        revision: 1,
      },
    },
    201,
  )
}
