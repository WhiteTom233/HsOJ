import { fail, json, sameOriginPostGuard } from '../../core/http'
import type { Env } from '../../core/types'
import { getActor, type Actor } from '../auth/routes'
import { handleAppend } from './append'
import { standards, optimizations } from '../../../shared/contracts/compiler'
import {
  BATCH_PAGE_PROGRAMS,
  MAX_SOURCE_BYTES,
  withinBatchLimits,
} from '../../../shared/contracts/limits'
import { readTestdata } from '../../../shared/contracts/testdata'

type Problem = {
  id: string
  slug: string
  title: string
  kind: string
  cases_key: string
  limits_json: string
}
type Batch = {
  id: string
  created_by: string
  name: string
  status: string
  created_at: number
  updated_at: number
  uploading?: number
}
const uuid = () => crypto.randomUUID()
const stamp = () => new Date().toISOString()
const MAX_PAGE_BYTES = 10 * 1024 * 1024
const noStore = { 'cache-control': 'no-store' }
const allowed = (actor: Actor | null, batch: Batch) =>
  !!actor && (actor.isOwner || actor.userId === batch.created_by)

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared > MAX_PAGE_BYTES) throw new Error('too_large')
  const reader = req.body?.getReader(),
    chunks: Uint8Array[] = []
  let size = 0
  if (reader)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_PAGE_BYTES) {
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
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('bad_json')
  return value as Record<string, unknown>
}

async function getBatch(env: Env, id: string): Promise<Batch | null> {
  return env.DB.prepare(
    'SELECT id,created_by,name,status,created_at,updated_at,uploading FROM batches WHERE id=?',
  )
    .bind(id)
    .first<Batch>()
}
async function counts(env: Env, id: string) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) total,
    SUM(CASE WHEN s.status IN ('finished','done','failed') THEN 1 ELSE 0 END) finished,
    SUM(CASE WHEN s.status='running' THEN 1 ELSE 0 END) running
    FROM batch_programs p JOIN submissions s ON s.id=p.submission_id WHERE p.batch_id=?`,
  )
    .bind(id)
    .first<Record<string, number>>()
  return {
    total: Number(row?.total || 0),
    finished: Number(row?.finished || 0),
    running: Number(row?.running || 0),
  }
}
async function dto(env: Env, row: Batch, actor: Actor | null) {
  const c = await counts(env, row.id)
  const status = ['cancelled', 'failed'].includes(row.status)
    ? row.status
    : c.total > 0 && c.finished === c.total
      ? 'finished'
      : c.running
        ? 'running'
        : c.total === 0 && row.status === 'finished'
          ? 'finished'
          : 'queued'
  return {
    id: row.id,
    name: row.name,
    status,
    total: c.total,
    finished: c.finished,
    createdAt: Number(row.created_at),
    canManage: !!actor?.isOwner,
  }
}
async function authorize(env: Env, actor: Actor | null, id: string) {
  const batch = await getBatch(env, id)
  if (!batch || !allowed(actor, batch)) return null
  return batch
}
function supportsCpp(p: Problem) {
  if (p.kind !== 'program') return false
  try {
    const v: unknown = JSON.parse(p.limits_json || '{}')
    return (
      !!v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      (v as Record<string, unknown>).hasTestdata !== false
    )
  } catch {
    return true
  }
}
function snapshotLimits(value: string) {
  let limits: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(value || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      limits = parsed as Record<string, unknown>
  } catch {
    /* use legacy defaults */
  }
  return JSON.stringify({ ...limits, languages: ['cpp-native'] })
}

async function list(req: Request, env: Env, actor: Actor | null) {
  if (!actor)
    return json({
      batches: [],
      total: 0,
      page: 1,
      pageSize: 100,
      canCreate: false,
    })
  const url = new URL(req.url),
    rawPage = url.searchParams.get('page'),
    rawSize = url.searchParams.get('pageSize')
  const page =
    rawPage === null ? 1 : /^\d+$/.test(rawPage) ? Number(rawPage) : NaN
  const pageSize =
    rawSize === null ? 100 : /^\d+$/.test(rawSize) ? Number(rawSize) : NaN
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1
  )
    return fail(
      400,
      'invalid_pagination',
      'Page and pageSize must be positive integers',
    )
  const limit = Math.min(100, pageSize),
    offset = (page - 1) * limit
  if (!Number.isSafeInteger(offset))
    return fail(400, 'invalid_pagination', 'Page is too large')
  const owner = actor.isOwner ? 1 : 0,
    user = actor.userId
  const c = await env.DB.prepare(
    `SELECT COUNT(*) total FROM batches b WHERE (?=1 OR b.created_by=?) AND COALESCE(b.uploading,0)=0`,
  )
    .bind(owner, user)
    .first<{ total: number }>()
  const rows =
    (
      await env.DB.prepare(
        `SELECT b.*,COUNT(bp.id) total,SUM(CASE WHEN s.status IN ('finished','done','failed') THEN 1 ELSE 0 END) finished,SUM(CASE WHEN s.status='running' THEN 1 ELSE 0 END) running FROM batches b LEFT JOIN batch_programs bp ON bp.batch_id=b.id LEFT JOIN submissions s ON s.id=bp.submission_id WHERE (?=1 OR b.created_by=?) AND COALESCE(b.uploading,0)=0 GROUP BY b.id ORDER BY b.created_at DESC,b.id DESC LIMIT ? OFFSET ?`,
      )
        .bind(owner, user, limit, offset)
        .all<Record<string, unknown>>()
    ).results || []
  const batches = rows.map((r) => {
    const total = Number(r.total || 0),
      finished = Number(r.finished || 0),
      running = Number(r.running || 0)
    const status = ['cancelled', 'failed'].includes(String(r.status))
      ? r.status
      : total > 0 && finished === total
        ? 'finished'
        : running
          ? 'running'
          : total === 0 && r.status === 'finished'
            ? 'finished'
            : 'queued'
    return {
      id: r.id,
      name: r.name,
      status,
      total,
      finished,
      createdAt: Number(r.created_at),
      canManage: !!actor.isOwner,
    }
  })
  return json({
    batches,
    total: Number(c?.total || 0),
    page,
    pageSize: limit,
    canCreate: true,
  })
}

async function create(req: Request, env: Env, actor: Actor | null) {
  if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
  let input: Record<string, unknown>
  try {
    input = await readBody(req)
  } catch (e) {
    return fail(
      400,
      'invalid_body',
      e instanceof Error && e.message === 'too_large'
        ? 'Batch page exceeds 10 MiB'
        : 'Invalid JSON body',
    )
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  const rawProblems = input.problems,
    rawPrograms = input.programs,
    rawSkipped = input.skipped === undefined ? [] : input.skipped
  if (!name || name.length > 120)
    return fail(
      400,
      'invalid_batch',
      'Batch name must contain 1–120 characters',
    )
  if (
    !Array.isArray(rawProblems) ||
    rawProblems.length < 1 ||
    rawProblems.length > 100
  )
    return fail(400, 'invalid_problems', 'Choose 1–100 problems')
  if (!Array.isArray(rawPrograms) || rawPrograms.length > BATCH_PAGE_PROGRAMS)
    return fail(
      400,
      'invalid_programs',
      `A batch page may contain at most ${BATCH_PAGE_PROGRAMS} programs`,
    )
  if (!Array.isArray(rawSkipped) || rawSkipped.length > 500)
    return fail(
      400,
      'invalid_skipped',
      'A batch may contain at most 500 skipped paths',
    )
  const chosen: {
      problem: Problem
      label: string
      slug: string
      position: number
    }[] = [],
    labels = new Set<string>(),
    slugs = new Set<string>()
  for (let i = 0; i < rawProblems.length; i++) {
    const x = rawProblems[i]
    if (!x || typeof x !== 'object' || Array.isArray(x))
      return fail(400, 'invalid_problems', 'Problem entry is invalid')
    const v = x as Record<string, unknown>,
      slug = typeof v.slug === 'string' ? v.slug.trim() : '',
      label = typeof v.label === 'string' ? v.label.trim() : ''
    if (
      !slug ||
      !/^[\p{Script=Han}A-Za-z0-9_-]{1,64}$/u.test(label) ||
      labels.has(label.toLocaleLowerCase()) ||
      slugs.has(slug.toLocaleLowerCase())
    )
      return fail(
        400,
        'invalid_problems',
        'Problem aliases and slugs must be distinct; aliases may use 1–64 letters, digits, underscore, or hyphen',
      )
    const problem = await env.DB.prepare(
      'SELECT id,slug,title,kind,cases_key,limits_json FROM problems WHERE slug=?',
    )
      .bind(slug)
      .first<Problem>()
    if (!problem || !supportsCpp(problem))
      return fail(
        400,
        'invalid_problems',
        problem?.kind === 'program'
          ? '这道题还没有测试数据'
          : `Problem ${slug} is unavailable for C++ testing`,
      )
    labels.add(label.toLocaleLowerCase())
    slugs.add(slug.toLocaleLowerCase())
    chosen.push({ problem, label, slug, position: i })
  }
  const byLabel = new Map(chosen.map((p) => [p.label.toLocaleLowerCase(), p]))
  const selected: {
    name: string
    label: string
    source: string
    path: string
    item: (typeof chosen)[number]
  }[] = []
  const entrants = new Set<string>(),
    cells = new Set<string>(),
    paths = new Set<string>()
  for (const x of rawPrograms) {
    if (!x || typeof x !== 'object' || Array.isArray(x))
      return fail(400, 'invalid_programs', 'Program entry is invalid')
    const p = x as Record<string, unknown>,
      player = typeof p.name === 'string' ? p.name.trim() : '',
      label = typeof p.label === 'string' ? p.label.trim() : '',
      path = typeof p.path === 'string' ? p.path : '',
      source = typeof p.source === 'string' ? p.source : null,
      item = byLabel.get(label.toLocaleLowerCase())
    const pathParts = path.split('/')
    const safePath =
      path.length <= 500 &&
      !path.startsWith('/') &&
      !/^[a-z]:/i.test(path) &&
      !/[\\\0\x00-\x1f\x7f]/.test(path) &&
      pathParts.every((part) => part !== '' && part !== '.' && part !== '..') &&
      /\.cpp$/i.test(path) &&
      /^[\p{L}\p{N}_. ()-]{1,64}$/u.test(
        pathParts.at(-1)?.replace(/\.cpp$/i, '') || '',
      ) &&
      !['.', '..'].includes(pathParts.at(-1)?.replace(/\.cpp$/i, '') || '')
    if (!player || player.length > 100 || !item || source === null || !safePath)
      return fail(
        400,
        'invalid_programs',
        'Program, problem alias, source, or relative .cpp path is invalid',
      )
    const bytes = new TextEncoder().encode(source).byteLength
    if (bytes > MAX_SOURCE_BYTES)
      return fail(
        400,
        'source_too_large',
        'Each C++ source must be 100 KiB or smaller',
      )
    const nk = player.normalize('NFKC').toLocaleLowerCase(),
      ck = `${nk}\0${item.problem.id}`,
      fk = path.normalize('NFKC').toLocaleLowerCase()
    if (cells.has(ck) || paths.has(fk))
      return fail(
        400,
        'duplicate_program',
        'Each player may submit one program per problem, and file stems must be unique',
      )
    cells.add(ck)
    paths.add(fk)
    entrants.add(player)
    selected.push({ name: player, label: item.label, source, path, item })
  }
  if (!selected.length)
    return fail(
      400,
      'empty_batch',
      'At least one program must match a selected problem',
    )
  const skips: { path: string; reason: string }[] = []
  for (const x of rawSkipped) {
    if (!x || typeof x !== 'object' || Array.isArray(x))
      return fail(400, 'invalid_skipped', 'Skipped path entry is invalid')
    const p = x as Record<string, unknown>,
      path = typeof p.path === 'string' ? p.path : '',
      reason = typeof p.reason === 'string' ? p.reason : ''
    if (!path || path.length > 500 || !reason || reason.length > 500)
      return fail(
        400,
        'invalid_skipped',
        'Skipped path and reason are required',
      )
    skips.push({ path, reason })
  }
  const caseCounts = new Map<string, number>()
  for (const x of chosen) {
    let count: unknown
    try {
      count = (
        JSON.parse(x.problem.limits_json || '{}') as Record<string, unknown>
      ).caseCount
    } catch {
      count = undefined
    }
    if (Number.isSafeInteger(count) && Number(count) >= 0)
      caseCounts.set(x.problem.id, Number(count))
    else {
      const obj = await env.BUCKET.get(x.problem.cases_key)
      if (!obj)
        return fail(
          400,
          'invalid_problems',
          `Test data for ${x.slug} is unavailable`,
        )
      const testdata = readTestdata(await obj.json())
      caseCounts.set(
        x.problem.id,
        testdata.groups.reduce((sum, group) => sum + group.cases.length, 0),
      )
    }
  }
  const normalizedEntrants = new Set(
    selected.map((p) => p.name.normalize('NFKC').toLocaleLowerCase()),
  )
  const tests = selected.reduce(
    (sum, p) => sum + (caseCounts.get(p.item.problem.id) || 0),
    0,
  )
  if (!withinBatchLimits(normalizedEntrants.size, tests))
    return fail(400, 'batch_limit', 'Batch entrant or test limit exceeded')
  const id = uuid(),
    now = Date.now(),
    createdAt = stamp(),
    objectKeys: string[] = []
  try {
    const snapshots = new Map<string, { cases: string; limits: string }>()
    for (const item of chosen) {
      if (!(await env.BUCKET.head(item.problem.cases_key)))
        throw new Error('missing_cases')
      snapshots.set(item.problem.id, {
        cases: item.problem.cases_key,
        limits: JSON.stringify({
          ...JSON.parse(snapshotLimits(item.problem.limits_json)),
          caseCount: caseCounts.get(item.problem.id),
        }),
      })
    }
    const entrantIds = new Map<string, string>()
    for (const p of selected)
      if (!entrantIds.has(p.name.normalize('NFKC').toLocaleLowerCase()))
        entrantIds.set(p.name.normalize('NFKC').toLocaleLowerCase(), uuid())
    const programData = selected.map((p) => {
      const eid = entrantIds.get(p.name.normalize('NFKC').toLocaleLowerCase())!,
        pid = uuid(),
        key = `batches/${id}/sources/${pid}.cpp`
      objectKeys.push(key)
      return { p, eid, pid, key, sid: uuid() }
    })
    let cursor = 0,
      failed = false
    await Promise.allSettled(
      Array.from({ length: Math.min(5, programData.length) }, async () => {
        while (cursor < programData.length) {
          const q = programData[cursor++]
          try {
            await env.BUCKET.put(q.key, q.p.source, {
              httpMetadata: { contentType: 'text/plain; charset=utf-8' },
            })
          } catch {
            failed = true
          }
        }
      }),
    )
    if (failed) throw new Error('source_write_failed')
    const chosenCases = JSON.stringify(
      Object.fromEntries(
        chosen.map((x) => [x.problem.id, snapshots.get(x.problem.id)!.cases]),
      ),
    )
    const stmts = [
      env.DB.prepare(
        `INSERT INTO batches(id,created_by,name,status,created_at,updated_at,uploading,entrant_count,test_count) SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM problems p JOIN json_each(?) selected ON selected.key=p.id WHERE p.cases_key!=selected.value OR json_extract(p.limits_json,'$.hasTestdata')=0)`,
      ).bind(
        id,
        actor.userId,
        name,
        'queued',
        now,
        now,
        input.more === true ? 1 : 0,
        normalizedEntrants.size,
        tests,
        chosenCases,
      ),
    ]
    for (const item of chosen) {
      const s = snapshots.get(item.problem.id)!
      stmts.push(
        env.DB.prepare(
          `INSERT INTO batch_problems(batch_id,problem_id,label,slug,title,points,position,cases_key,limits_json) VALUES(?,?,?,?,?,?,?,?,?)`,
        ).bind(
          id,
          item.problem.id,
          item.label,
          item.slug,
          item.problem.title,
          100,
          item.position,
          s.cases,
          s.limits,
        ),
      )
    }
    for (const [key, eid] of entrantIds) {
      const entrant = `batch:${id}:${eid}`
      stmts.push(
        env.DB.prepare(
          'INSERT INTO batch_entrants(batch_id,user_id,name,name_key) VALUES(?,?,?,?)',
        ).bind(
          id,
          entrant,
          selected.find(
            (p) => p.name.normalize('NFKC').toLocaleLowerCase() === key,
          )!.name,
          key,
        ),
      )
    }
    for (const { p, eid, pid, key, sid } of programData) {
      const entrant = `batch:${id}:${eid}`,
        s = snapshots.get(p.item.problem.id)!
      stmts.push(
        env.DB.prepare(
          `INSERT INTO submissions(id,user_id,problem_id,language,source_key,status,created_at,updated_at,standard,optimization,scope,batch_id,cases_key,limits_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).bind(
          sid,
          entrant,
          p.item.problem.id,
          'cpp-native',
          key,
          'queued',
          createdAt,
          createdAt,
          standards.at(-1)!,
          optimizations.at(-1)!,
          'batch',
          id,
          s.cases,
          s.limits,
        ),
      )
      stmts.push(
        env.DB.prepare(
          `INSERT INTO batch_programs(id,batch_id,entrant_id,problem_id,source_key,path,path_key,submission_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
        ).bind(
          pid,
          id,
          entrant,
          p.item.problem.id,
          key,
          p.path,
          p.path.normalize('NFKC').toLocaleLowerCase(),
          sid,
          now,
        ),
      )
    }
    stmts.push(
      env.DB.prepare(
        'INSERT INTO batch_logs(batch_id,at,level,message) VALUES(?,?,?,?)',
      ).bind(
        id,
        now,
        'info',
        `批量任务已加入队列：${selected.length} 个程序，${normalizedEntrants.size} 位选手，${skips.length} 个跳过路径。`,
      ),
    )
    for (const skip of skips)
      stmts.push(
        env.DB.prepare(
          'INSERT INTO batch_logs(batch_id,at,level,message,path) VALUES(?,?,?,?,?)',
        ).bind(id, now, 'warning', skip.reason, skip.path),
      )
    await env.DB.batch(stmts)
  } catch {
    const committed = await getBatch(env, id)
    if (committed) return json({ batch: await dto(env, committed, actor) }, 201)
    await Promise.allSettled(objectKeys.map((k) => env.BUCKET.delete(k)))
    return fail(500, 'batch_create_failed', 'Batch could not be prepared')
  }
  const batch = await getBatch(env, id)
  return json({ batch: await dto(env, batch!, actor) }, 201)
}

function parseCases(value: unknown): Record<string, unknown>[] {
  try {
    const v: unknown = JSON.parse(String(value || '{}'))
    return v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Array.isArray((v as Record<string, unknown>).cases)
      ? (v as { cases: Record<string, unknown>[] }).cases
      : []
  } catch {
    return []
  }
}
const caseCount = (v: unknown) => Math.min(500, parseCases(v).length)
function runtime(v: unknown): number | null {
  const xs = parseCases(v)
    .map((x) => Number(x.timeMs))
    .filter((n) => Number.isFinite(n) && n >= 0)
  return xs.length ? xs.reduce((a, b) => a + b, 0) : null
}

async function detail(req: Request, env: Env, id: string, actor: Actor | null) {
  const auth = await authorize(env, actor, id)
  if (!auth) return fail(404, 'not_found', 'Batch not found')
  const url = new URL(req.url)
  const rawPage = url.searchParams.get('page')
  const page =
    rawPage === null ? 1 : /^\d+$/.test(rawPage) ? Number(rawPage) : NaN
  const query = (url.searchParams.get('q') || '').trim().slice(0, 100)
  if (!Number.isSafeInteger(page) || page < 1)
    return fail(400, 'invalid_pagination', 'Page must be a positive integer')
  const offset = (page - 1) * 100
  if (!Number.isSafeInteger(offset))
    return fail(400, 'invalid_pagination', 'Page is too large')
  const pageRows = await env.DB.prepare(
    `WITH scores AS (SELECT e.user_id,e.name,SUM(COALESCE(s.score,0)) points,SUM(CASE WHEN lower(s.verdict) IN ('ac','accepted') THEN 1 ELSE 0 END) solved FROM batch_entrants e JOIN batch_programs bp ON bp.batch_id=e.batch_id AND bp.entrant_id=e.user_id JOIN submissions s ON s.id=bp.submission_id WHERE e.batch_id=? GROUP BY e.user_id), ranked AS (SELECT *,rank() OVER(ORDER BY points DESC,solved DESC) AS place FROM scores) SELECT *,COUNT(*) OVER() AS n FROM ranked WHERE instr(lower(name),lower(?))>0 ORDER BY place,name LIMIT 100 OFFSET ?`,
  )
    .bind(id, query, offset)
    .all<{ user_id: string; name: string; place: number; n: number }>()
  const selected = pageRows.results || []
  const entrantIds = JSON.stringify(selected.map((r) => r.user_id))
  const entrantTotal = Number(selected[0]?.n || 0)
  const [pr, sr, lr, batch] = await Promise.all([
    env.DB.prepare(
      'SELECT problem_id,label,points,slug,title,position FROM batch_problems WHERE batch_id=? ORDER BY position',
    )
      .bind(id)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT e.user_id,e.name,bp.id program_id,bp.path,p.problem_id,p.label,p.points,s.status,s.verdict,s.score,s.result_json,s.updated_at FROM batch_entrants e JOIN json_each(?) selected ON selected.value=e.user_id JOIN batch_programs bp ON bp.batch_id=e.batch_id AND bp.entrant_id=e.user_id JOIN batch_problems p ON p.batch_id=bp.batch_id AND p.problem_id=bp.problem_id JOIN submissions s ON s.id=bp.submission_id AND s.scope='batch' AND s.batch_id=bp.batch_id AND s.problem_id=bp.problem_id AND s.source_key=bp.source_key WHERE e.batch_id=?`,
    )
      .bind(entrantIds, id)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      'SELECT at,level,message,path FROM batch_logs WHERE batch_id=? ORDER BY id DESC LIMIT 500',
    )
      .bind(id)
      .all<Record<string, unknown>>(),
    dto(env, auth, actor),
  ])
  const problems = pr.results || [],
    subs = sr.results || [],
    byUser = new Map<string, Map<string, Record<string, unknown>>>(),
    names = new Map<string, string>()
  for (const s of subs) {
    const uid = String(s.user_id)
    names.set(uid, String(s.name))
    const cells = byUser.get(uid) || new Map()
    cells.set(String(s.problem_id), s)
    byUser.set(uid, cells)
  }
  const rows = selected
    .map(
      (entrant) =>
        [
          entrant.user_id,
          byUser.get(entrant.user_id) ||
            new Map<string, Record<string, unknown>>(),
        ] as const,
    )
    .map(([uid, cells]) => {
      const problemRows = problems.map((p) => {
        const s = cells.get(String(p.problem_id)),
          grade = Math.min(100, Math.max(0, Number(s?.score || 0))),
          evaluated = ['finished', 'done', 'failed'].includes(String(s?.status))
        return {
          label: p.label,
          ...(s ? { programId: s.program_id } : {}),
          score:
            s && evaluated && s.score !== null && s.score !== undefined
              ? Math.round((grade * Number(p.points)) / 100)
              : null,
          solved:
            !!evaluated &&
            ['ac', 'accepted'].includes(String(s?.verdict || '').toLowerCase()),
          ...(s
            ? {
                status: s.status,
                verdict: s.verdict,
                runtimeMs: runtime(s.result_json),
                caseCount: caseCount(s.result_json),
              }
            : {}),
        }
      })
      const runtimes = problemRows
        .map((p) => p.runtimeMs)
        .filter((n): n is number => typeof n === 'number')
      return {
        uid,
        name: names.get(uid) || '',
        score: problemRows.reduce((n, p) => n + (p.score || 0), 0),
        solved: problemRows.filter((p) => p.solved).length,
        runtimeMs: runtimes.length ? runtimes.reduce((a, b) => a + b, 0) : null,
        problems: problemRows,
      }
    })
  const ranked = rows.map((r, i) => {
    const { uid: _, ...publicRow } = r
    return { rank: selected[i].place, ...publicRow }
  })
  const programLogs = subs
    .filter((s) => s.status !== 'queued')
    .map((s) => {
      const evaluated = ['finished', 'done', 'failed'].includes(
        String(s.status),
      )
      const score =
        evaluated && s.score !== null && s.score !== undefined
          ? Math.round(
              (Math.min(100, Math.max(0, Number(s.score))) * Number(s.points)) /
                100,
            )
          : null
      const status =
        s.status === 'running'
          ? '评测中'
          : evaluated
            ? '评测完成'
            : String(s.status)
      return {
        at: Date.parse(String(s.updated_at || '')) || null,
        level: s.status === 'failed' ? 'error' : 'info',
        message: `${s.name} · ${s.label}：${status}${score === null ? '' : `，得分 ${score}`}${s.verdict ? `（${s.verdict}）` : ''}`,
        path: s.path,
      }
    })
  const logs = [...(lr.results || []), ...programLogs].sort(
    (a, b) => Number(b.at || 0) - Number(a.at || 0),
  )
  const safeProblems = problems.map((p) => ({
    label: p.label,
    slug: p.slug,
    title: p.title,
    points: Number(p.points),
  }))
  const progressRows =
    (
      await env.DB.prepare(
        "SELECT bp.problem_id,COUNT(*) total,SUM(CASE WHEN s.status IN ('finished','done','failed') THEN 1 ELSE 0 END) finished,SUM(CASE WHEN s.status='running' THEN 1 ELSE 0 END) active FROM batch_programs bp JOIN submissions s ON s.id=bp.submission_id WHERE bp.batch_id=? GROUP BY bp.problem_id",
      )
        .bind(id)
        .all<{
          problem_id: string
          total: number
          finished: number
          active: number
        }>()
    ).results || []
  const progressByProblem = new Map(progressRows.map((r) => [r.problem_id, r]))
  const progress = problems.map((p) => {
    const row = progressByProblem.get(String(p.problem_id))
    return {
      label: p.label,
      total: Number(row?.total || 0),
      finished: Number(row?.finished || 0),
      active: Number(row?.active || 0),
    }
  })
  return json({
    batch,
    problems: safeProblems,
    rows: ranked,
    logs,
    progress,
    page,
    pageSize: 100,
    entrantTotal,
  })
}

async function program(
  env: Env,
  batchId: string,
  programId: string,
  actor: Actor | null,
) {
  const auth = await authorize(env, actor, batchId)
  if (!auth) return fail(404, 'not_found', 'Program not found')
  const row = await env.DB.prepare(
    `SELECT bp.id,bp.path,bp.source_key,bp.problem_id,e.name,p.label,p.points,s.scope,s.batch_id,s.problem_id submission_problem_id,s.source_key submission_source_key,s.status,s.verdict,s.score,s.result_json FROM batch_programs bp JOIN batch_entrants e ON e.batch_id=bp.batch_id AND e.user_id=bp.entrant_id JOIN batch_problems p ON p.batch_id=bp.batch_id AND p.problem_id=bp.problem_id JOIN submissions s ON s.id=bp.submission_id WHERE bp.id=? AND bp.batch_id=?`,
  )
    .bind(programId, batchId)
    .first<Record<string, unknown>>()
  if (
    !row ||
    row.scope !== 'batch' ||
    row.batch_id !== batchId ||
    row.problem_id !== row.submission_problem_id ||
    !row.source_key ||
    row.source_key !== row.submission_source_key ||
    row.source_key !== `batches/${batchId}/sources/${programId}.cpp`
  )
    return fail(404, 'not_found', 'Program not found')
  let obj
  try {
    obj = await env.BUCKET.get(String(row.source_key))
  } catch {
    return fail(404, 'not_found', 'Program not found')
  }
  if (!obj) return fail(404, 'not_found', 'Program not found')
  let source: string
  try {
    source = await obj.text()
  } catch {
    return fail(404, 'not_found', 'Program not found')
  }
  if (!(await authorize(env, actor, batchId)))
    return fail(404, 'not_found', 'Program not found')
  const evaluated = ['finished', 'done', 'failed'].includes(String(row.status))
  const grade = Math.min(100, Math.max(0, Number(row.score || 0)))
  return json({
    program: {
      id: row.id,
      name: row.name,
      label: row.label,
      path: row.path,
      source,
      status: row.status,
      verdict: row.verdict,
      score:
        evaluated && row.score !== null && row.score !== undefined
          ? Math.round((grade * Number(row.points || 0)) / 100)
          : null,
      runtimeMs: runtime(row.result_json),
      caseCount: caseCount(row.result_json),
    },
  })
}

async function rename(req: Request, env: Env, id: string, actor: Actor | null) {
  const auth = await authorize(env, actor, id)
  if (!auth) return fail(404, 'not_found', 'Batch not found')
  if (!actor?.isOwner)
    return fail(403, 'forbidden', 'Only the site owner can manage batches')
  let input
  try {
    input = await readBody(req)
  } catch {
    return fail(400, 'invalid_body', 'Invalid JSON body')
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 120)
    return fail(400, 'invalid_name', 'Batch name must contain 1–120 characters')
  await env.DB.batch([
    env.DB.prepare('UPDATE batches SET name=?,updated_at=? WHERE id=?').bind(
      name,
      Date.now(),
      id,
    ),
    env.DB.prepare(
      'INSERT INTO batch_logs(batch_id,at,level,message) VALUES(?,?,?,?)',
    ).bind(id, Date.now(), 'info', '批量任务已重命名。'),
  ])
  return json({ batch: await dto(env, { ...auth, name }, actor) })
}
async function stop(env: Env, id: string, actor: Actor | null) {
  const auth = await authorize(env, actor, id)
  if (!auth) return fail(404, 'not_found', 'Batch not found')
  if (!actor?.isOwner)
    return fail(403, 'forbidden', 'Only the site owner can manage batches')
  const now = Date.now(),
    result = await env.DB.batch([
      env.DB.prepare(
        `UPDATE batches SET status='cancelled',updated_at=? WHERE id=? AND status IN ('queued','running') AND EXISTS(SELECT 1 FROM batch_programs bp JOIN submissions s ON s.id=bp.submission_id WHERE bp.batch_id=batches.id AND s.status IN ('queued','running'))`,
      ).bind(now, id),
      env.DB.prepare(
        `UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,last_error='Batch cancelled',lease_token=NULL,lease_until=NULL,node_id=NULL,updated_at=? WHERE batch_id=? AND scope='batch' AND status IN ('queued','running') AND EXISTS(SELECT 1 FROM batches b WHERE b.id=? AND b.status='cancelled')`,
      ).bind(
        JSON.stringify({ verdict: 'JE', score: 0, cancelled: true, cases: [] }),
        stamp(),
        id,
        id,
      ),
      env.DB.prepare(
        `INSERT INTO batch_logs(batch_id,at,level,message) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM batches WHERE id=? AND status='cancelled' AND updated_at=?)`,
      ).bind(id, now, 'warning', '已停止批量任务中的排队程序。', id, now),
    ])
  if (!result[0]?.meta?.changes)
    return fail(409, 'batch_not_running', 'Batch is no longer running')
  const updated = await getBatch(env, id)
  return json({ batch: await dto(env, updated!, actor) })
}
async function remove(env: Env, id: string, actor: Actor | null) {
  const auth = await authorize(env, actor, id)
  if (!auth) return fail(404, 'not_found', 'Batch not found')
  if (!actor?.isOwner)
    return fail(403, 'forbidden', 'Only the site owner can manage batches')
  const keys =
    (
      await env.DB.prepare(
        'SELECT source_key FROM batch_programs WHERE batch_id=?',
      )
        .bind(id)
        .all<{ source_key: string }>()
    ).results || []
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,last_error='Batch deleted',lease_token=NULL,lease_until=NULL,node_id=NULL,updated_at=? WHERE batch_id=? AND scope='batch' AND status IN ('queued','running')`,
    ).bind(
      JSON.stringify({ verdict: 'JE', score: 0, cancelled: true, cases: [] }),
      stamp(),
      id,
    ),
    env.DB.prepare('DELETE FROM batches WHERE id=?').bind(id),
  ])
  await Promise.allSettled(keys.map((k) => env.BUCKET.delete(k.source_key)))
  return json({ deleted: true, id })
}

async function cancelUpload(env: Env, id: string, actor: Actor | null) {
  if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
  const row = await env.DB.prepare(
    'SELECT created_by,uploading,status FROM batches WHERE id=?',
  )
    .bind(id)
    .first<{ created_by: string; uploading: number; status: string }>()
  if (
    !row ||
    row.created_by !== actor.userId ||
    Number(row.uploading) !== 1 ||
    row.status !== 'queued'
  )
    return fail(404, 'not_found', 'Upload not found')
  const keys =
    (
      await env.DB.prepare(
        'SELECT source_key FROM batch_programs WHERE batch_id=?',
      )
        .bind(id)
        .all<{ source_key: string }>()
    ).results || []
  const removed = await env.DB.prepare(
    "DELETE FROM batches WHERE id=? AND created_by=? AND uploading=1 AND status='queued' RETURNING id",
  )
    .bind(id, actor.userId)
    .all<{ id: string }>()
  if (!removed.results?.length)
    return fail(409, 'upload_changed', 'Upload is no longer active')
  await env.DB.batch([
    env.DB.prepare('DELETE FROM batch_programs WHERE batch_id=?').bind(id),
    env.DB.prepare('DELETE FROM batch_problems WHERE batch_id=?').bind(id),
    env.DB.prepare('DELETE FROM batch_entrants WHERE batch_id=?').bind(id),
    env.DB.prepare(
      "DELETE FROM submissions WHERE batch_id=? AND scope='batch'",
    ).bind(id),
    env.DB.prepare('DELETE FROM batch_logs WHERE batch_id=?').bind(id),
  ])
  await Promise.allSettled(keys.map((k) => env.BUCKET.delete(k.source_key)))
  return json({ cancelled: true, id })
}

export async function handleBatches(
  req: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  const listMatch = path === '/api/batches',
    programMatch = path.match(
      /^\/api\/batches\/([0-9a-f-]{36})\/programs\/([0-9a-f-]{36})$/i,
    ),
    detailMatch = path.match(
      /^\/api\/batches\/([0-9a-f-]{36})(?:\/(rename|stop|delete|append|cancel-upload))?$/i,
    )
  if (!listMatch && !programMatch && !detailMatch) return null
  try {
    const actor = await getActor(req, env)
    if (req.method === 'POST') {
      const guard = sameOriginPostGuard(req)
      if (guard) return guard
    }
    if (listMatch) {
      if (req.method === 'GET') return await list(req, env, actor)
      if (req.method === 'POST') return await create(req, env, actor)
      return new Response(null, {
        status: 405,
        headers: { allow: 'GET, POST', ...noStore },
      })
    }
    if (programMatch) {
      if (req.method === 'GET')
        return await program(env, programMatch[1], programMatch[2], actor)
      return new Response(null, {
        status: 405,
        headers: { allow: 'GET', ...noStore },
      })
    }
    const [, id, action] = detailMatch!
    if (action === 'append' && req.method === 'POST')
      return await handleAppend(req, env, actor, id)
    if (action === 'cancel-upload' && req.method === 'POST')
      return await cancelUpload(env, id, actor)
    if (!action && req.method === 'GET')
      return await detail(req, env, id, actor)
    if (action === 'rename' && req.method === 'POST')
      return await rename(req, env, id, actor)
    if (action === 'stop' && req.method === 'POST')
      return await stop(env, id, actor)
    if (action === 'delete' && req.method === 'POST')
      return await remove(env, id, actor)
    return new Response(null, {
      status: 405,
      headers: { allow: action ? 'POST' : 'GET', ...noStore },
    })
  } catch {
    return fail(500, 'batch_error', 'Batch operation failed')
  }
}
