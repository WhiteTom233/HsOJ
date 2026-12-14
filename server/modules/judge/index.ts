import type { Env } from '../../core/types'
import { body, digest, fail, json } from '../../core/http'
import {
  flattenTestdata,
  readTestdata,
  type Testdata,
} from '../../../shared/contracts/testdata'
import { streamJobJson } from '../problems/read-data'

const LEASE_MS = 10 * 60_000
const MAX_ATTEMPTS = 3
const NODE_ID = 'native-worker'
type CompilerProfile = {
  compiler: 'g++'
  standard: string
  optimization: '-O0' | '-O2'
}
const supportedProfiles: CompilerProfile[] = [11, 14, 17, 20, 23].flatMap(
  (year) =>
    ['-O0', '-O2'].map((optimization) => ({
      compiler: 'g++',
      standard: `c++${year}`,
      optimization: optimization as '-O0' | '-O2',
    })),
)
const VERDICTS = new Set(['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'JE'])
type Verdict = 'AC' | 'WA' | 'CE' | 'RE' | 'TLE' | 'MLE' | 'OLE' | 'JE'
type CaseResult = { verdict: Verdict; timeMs?: number }
type JudgeResult = {
  verdict: Verdict
  score: number
  cases: CaseResult[]
  message?: string
}
type TestCase = { input: string; expected: string }
type Job = {
  protocolVersion: 1
  id: string
  leaseToken: string
  attempt: number
  leaseUntil: number
  profile: CompilerProfile
  source: string
  tests: TestCase[]
  limits: { timeMs: number; memoryMb: number }
  testdata?: import('../../../shared/contracts/testdata').Testdata
}

const stampIso = () => new Date().toISOString()
const encode = (value: unknown) => JSON.stringify(value)
const count = (row: { n?: unknown } | null) => Number(row?.n) || 0

async function authorized(req: Request, env: Env): Promise<boolean> {
  const token = req.headers.get('X-HsOJ-Node') || ''
  const expected = String(env.NATIVE_NODE_SHA256 || '').toLowerCase()
  if (!token || !/^[a-f0-9]{64}$/.test(expected)) return false
  return (await digest(token)) === expected
}

async function touchNode(db: Env['DB'], tokenHash: string): Promise<number> {
  const stamp = Date.now()
  await db
    .prepare(
      "INSERT INTO nodes(id,name,token_hash,languages_json,created_by,created_at,last_seen_at,revoked_at) VALUES(?,'HsOJ native worker',?,'[\"cpp-native\"]','system',?,?,NULL) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,last_seen_at=excluded.last_seen_at",
    )
    .bind(NODE_ID, tokenHash, stampIso(), stamp)
    .run()
  return stamp
}

async function expireLeases(db: Env['DB'], stamp = Date.now()): Promise<void> {
  await db
    .prepare(
      "UPDATE submissions SET status=CASE WHEN attempts>=max_attempts THEN 'finished' ELSE 'queued' END,verdict=CASE WHEN attempts>=max_attempts THEN 'JE' ELSE verdict END,score=CASE WHEN attempts>=max_attempts THEN 0 ELSE score END,result_json=CASE WHEN attempts>=max_attempts THEN ? ELSE result_json END,lease_token=NULL,lease_until=NULL,node_id=NULL,updated_at=? WHERE language='cpp-native' AND status='running' AND lease_until<?",
    )
    .bind(
      encode({
        verdict: 'JE',
        score: 0,
        cases: [],
        message: 'Native worker lease expired too many times',
      }),
      stampIso(),
      stamp,
    )
    .run()
}

export async function nativeHealth(db: Env['DB']): Promise<{
  online: boolean
  lastSeenAt: number | null
  queued: number
  running: number
}> {
  await expireLeases(db)
  const [node, queued, running] = await Promise.all([
    db
      .prepare(
        'SELECT last_seen_at FROM nodes WHERE id=? AND revoked_at IS NULL',
      )
      .bind(NODE_ID)
      .first<{ last_seen_at?: unknown }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM submissions s
         JOIN problems p ON p.id=s.problem_id
         WHERE s.language='cpp-native' AND s.status='queued'
           AND s.user_id!='__native_verify__'
           AND (s.scope='practice' AND s.batch_id IS NULL OR
             s.scope='batch' AND s.batch_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM batches b WHERE b.id=s.batch_id AND b.status IN ('queued','running') AND b.uploading=0))`,
      )
      .first<{ n?: unknown }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM submissions s
         JOIN problems p ON p.id=s.problem_id
         WHERE s.language='cpp-native' AND s.status='running'
           AND s.user_id!='__native_verify__'
           AND (s.scope='practice' AND s.batch_id IS NULL OR
             s.scope='batch' AND s.batch_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM batches b WHERE b.id=s.batch_id AND b.status IN ('queued','running') AND b.uploading=0))`,
      )
      .first<{ n?: unknown }>(),
  ])
  const seen = Number(node?.last_seen_at)
  const lastSeenAt = Number.isFinite(seen) && seen > 0 ? seen : null
  return {
    online: lastSeenAt !== null && Date.now() - lastSeenAt < 90_000,
    lastSeenAt,
    queued: count(queued),
    running: count(running),
  }
}

function supportsProfile(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const p = value as Record<string, unknown>
  return supportedProfiles.some(
    (profile) =>
      profile.compiler === p.compiler &&
      profile.standard === p.standard &&
      profile.optimization === p.optimization,
  )
}

async function claim(
  db: Env['DB'],
  bucket: Env['BUCKET'],
  profiles: CompilerProfile[],
): Promise<Job | null> {
  const stamp = Date.now()
  await expireLeases(db, stamp)
  if (!profiles.length) return null
  const profileClause = profiles
    .map(() => '(standard=? AND optimization=?)')
    .join(' OR ')
  const binds = profiles.flatMap((profile) => [
    profile.standard,
    profile.optimization,
  ])
  const row = await db
    .prepare(
      `SELECT s.id,s.user_id,s.source_key,s.cases_key,s.limits_json,s.standard,s.optimization,s.attempts
       FROM submissions s JOIN problems p ON p.id=s.problem_id
       WHERE s.language='cpp-native' AND s.status='queued' AND s.attempts<s.max_attempts AND s.cases_key IS NOT NULL
         AND s.user_id!='__native_verify__'
         AND (s.scope='practice' AND s.batch_id IS NULL OR
           s.scope='batch' AND s.batch_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM batches b WHERE b.id=s.batch_id AND b.status IN ('queued','running') AND b.uploading=0))
         AND (${profileClause}) ORDER BY s.created_at,s.id LIMIT 1`,
    )
    .bind(...binds)
    .first<{
      id: string
      user_id: string
      source_key: string
      cases_key: string | null
      limits_json: string | null
      standard: string
      optimization: string
      attempts: number
    }>()
  if (!row) return null
  const profile = supportedProfiles.find(
    (candidate) =>
      candidate.standard === row.standard &&
      candidate.optimization === row.optimization,
  )!
  const leaseToken = crypto.randomUUID()
  const leaseUntil = stamp + LEASE_MS
  const update = await db
    .prepare(
      `UPDATE submissions SET status='running',attempts=attempts+1,lease_token=?,lease_until=?,node_id=?,updated_at=? WHERE id=? AND language='cpp-native' AND status='queued' AND attempts<max_attempts AND ((scope='practice' AND batch_id IS NULL) OR (scope='batch' AND batch_id IS NOT NULL AND EXISTS (SELECT 1 FROM batches b WHERE b.id=submissions.batch_id AND b.status IN ('queued','running') AND b.uploading=0)))`,
    )
    .bind(leaseToken, leaseUntil, NODE_ID, stampIso(), row.id)
    .run()
  if (!update.meta?.changes) return null
  const [sourceObj, casesObj] = await Promise.all([
    bucket.get(row.source_key),
    row.cases_key ? bucket.get(row.cases_key) : Promise.resolve(null),
  ])
  if (!sourceObj || !casesObj) {
    await db
      .prepare(
        "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE id=? AND status='running' AND lease_token=?",
      )
      .bind(
        encode({
          verdict: 'JE',
          score: 0,
          cases: [],
          message: !sourceObj
            ? 'Submission source is unavailable'
            : 'Problem test data is unavailable',
        }),
        stampIso(),
        row.id,
        leaseToken,
      )
      .run()
    return null
  }
  let cases: unknown
  let testdata: Testdata | undefined
  try {
    testdata = readTestdata(await casesObj.json())
    cases = flattenTestdata(testdata)
  } catch {
    cases = null
  }
  if (!Array.isArray(cases) || !cases.length || cases.length > 500) {
    await db
      .prepare(
        "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE id=? AND status='running' AND lease_token=?",
      )
      .bind(
        encode({
          verdict: 'JE',
          score: 0,
          cases: [],
          message: 'Problem test data is invalid',
        }),
        stampIso(),
        row.id,
        leaseToken,
      )
      .run()
    return null
  }
  const tests: TestCase[] = []
  for (const item of cases) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      await db
        .prepare(
          "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE id=? AND status='running' AND lease_token=?",
        )
        .bind(
          encode({
            verdict: 'JE',
            score: 0,
            cases: [],
            message: 'Problem test data is invalid',
          }),
          stampIso(),
          row.id,
          leaseToken,
        )
        .run()
      return null
    }
    const test = item as Record<string, unknown>
    const input = test.input
    const expected = test.expected ?? test.output
    if (typeof input !== 'string' || typeof expected !== 'string') {
      await db
        .prepare(
          "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE id=? AND status='running' AND lease_token=?",
        )
        .bind(
          encode({
            verdict: 'JE',
            score: 0,
            cases: [],
            message: 'Problem test data is invalid',
          }),
          stampIso(),
          row.id,
          leaseToken,
        )
        .run()
      return null
    }
    tests.push({ input, expected })
  }
  let limits: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(row.limits_json || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      limits = parsed as Record<string, unknown>
  } catch {
    /* use bounded defaults */
  }
  const timeMs = Math.max(
    50,
    Math.min(5000, Number(limits.timeMs ?? limits.time_ms) || 1000),
  )
  const memoryMb = Math.max(
    32,
    Math.min(512, Number(limits.memoryMb ?? limits.memory_mb) || 128),
  )
  return {
    protocolVersion: 1,
    id: row.id,
    leaseToken,
    attempt: Number(row.attempts) + 1,
    leaseUntil,
    profile,
    source: await sourceObj.text(),
    tests,
    limits: { timeMs, memoryMb },
    ...(testdata?.files.some((file) => file.chunks?.length)
      ? { testdata }
      : {}),
  }
}

function cleanResult(value: unknown): JudgeResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const result = value as Record<string, unknown>
  if (
    typeof result.verdict !== 'string' ||
    !VERDICTS.has(result.verdict) ||
    !Number.isInteger(result.score) ||
    Number(result.score) < 0 ||
    Number(result.score) > 100 ||
    !Array.isArray(result.cases) ||
    result.cases.length > 500
  )
    return null
  const cases: CaseResult[] = []
  for (const item of result.cases) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const one = item as Record<string, unknown>
    if (typeof one.verdict !== 'string' || !VERDICTS.has(one.verdict))
      return null
    const time = Number(one.timeMs)
    cases.push({
      verdict: one.verdict as Verdict,
      ...(Number.isFinite(time)
        ? { timeMs: Math.max(0, Math.min(3_600_000, time)) }
        : {}),
    })
  }
  return {
    verdict: result.verdict as Verdict,
    score: Number(result.score),
    cases,
    ...(typeof result.message === 'string'
      ? { message: result.message.slice(0, 1000) }
      : {}),
  }
}

async function finish(
  db: Env['DB'],
  id: string,
  leaseToken: string,
  clean: JudgeResult,
): Promise<'ok' | 'lost'> {
  const stamp = Date.now()
  const finishMarker = `finish:${await digest(leaseToken)}`
  const updated = await db
    .prepare(
      "UPDATE submissions SET status='finished',verdict=?,score=?,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL,last_error=? WHERE id=? AND language='cpp-native' AND status='running' AND node_id=? AND lease_token=? AND lease_until>=?",
    )
    .bind(
      clean.verdict,
      clean.score,
      encode(clean),
      stampIso(),
      finishMarker,
      id,
      NODE_ID,
      leaseToken,
      stamp,
    )
    .run()
  if (updated.meta?.changes) return 'ok'
  // A replay of the same accepted finish is harmless; a changed payload is fenced.
  const prior = await db
    .prepare(
      "SELECT status,result_json,last_error FROM submissions WHERE id=? AND language='cpp-native'",
    )
    .bind(id)
    .first<{
      status: string
      result_json: string | null
      last_error: string | null
    }>()
  if (
    prior?.status === 'finished' &&
    prior.result_json === encode(clean) &&
    prior.last_error === finishMarker
  )
    return 'ok'
  return 'lost'
}

/** Routes the authenticated native worker protocol. */
export async function handleJudge(
  req: Request,
  env: Env,
  path: string,
): Promise<Response> {
  const route = path.match(/^\/api\/native\/(heartbeat|poll|finish)$/)
  if (!route) return fail(404, 'not_found', 'Not found')
  if (req.method !== 'POST')
    return fail(405, 'method_not_allowed', 'POST required')
  if (!(await authorized(req, env)))
    return fail(
      401,
      'native_auth_required',
      'Valid native worker token required',
    )
  let input: Record<string, unknown>
  try {
    input = await body(req)
  } catch {
    return fail(400, 'bad_request', 'Invalid request body')
  }
  try {
    const existingNode = await env.DB.prepare(
      'SELECT revoked_at FROM nodes WHERE id=?',
    )
      .bind(NODE_ID)
      .first<{ revoked_at?: unknown }>()
    if (existingNode?.revoked_at)
      return fail(403, 'node_revoked', 'Native worker node has been revoked')
    const tokenHash = await digest(req.headers.get('X-HsOJ-Node') || '')
    if (route[1] === 'poll') {
      const caps = input.capabilities
      const profiles =
        caps && typeof caps === 'object' && !Array.isArray(caps)
          ? (caps as Record<string, unknown>).profiles
          : null
      if (
        input.protocolVersion !== 1 ||
        !Array.isArray(profiles) ||
        !profiles.some(supportsProfile)
      )
        return fail(
          426,
          'protocol_unsupported',
          'Protocol v1 and a supported compiler profile are required',
        )
      const acceptedProfiles = supportedProfiles.filter((supported) =>
        profiles.some(
          (candidate) =>
            supportsProfile(candidate) &&
            (candidate as Record<string, unknown>).standard ===
              supported.standard &&
            (candidate as Record<string, unknown>).optimization ===
              supported.optimization,
        ),
      )
      await touchNode(env.DB, tokenHash)
      const job = await claim(env.DB, env.BUCKET, acceptedProfiles)
      if (job?.testdata) {
        const iterator = streamJobJson(
          env,
          job as unknown as Record<string, unknown>,
          job.testdata,
        )
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              const next = await iterator.next()
              if (next.done) controller.close()
              else controller.enqueue(new TextEncoder().encode(next.value))
            },
            async cancel() {
              await iterator.return?.(undefined)
            },
          }),
          {
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            },
          },
        )
      }
      return json({ job })
    }
    if (route[1] === 'heartbeat') {
      const hasLease = input.id !== undefined || input.leaseToken !== undefined
      if (
        hasLease &&
        (typeof input.id !== 'string' || typeof input.leaseToken !== 'string')
      )
        return fail(
          400,
          'invalid_lease',
          'Submission id and lease token are required together',
        )
      await touchNode(env.DB, tokenHash)
      if (!hasLease) return json({ ok: true })
      const until = Date.now() + LEASE_MS
      const result = await env.DB.prepare(
        "UPDATE submissions SET lease_until=?,updated_at=? WHERE id=? AND language='cpp-native' AND status='running' AND node_id=? AND lease_token=? AND lease_until>=?",
      )
        .bind(
          until,
          stampIso(),
          input.id,
          NODE_ID,
          input.leaseToken,
          Date.now(),
        )
        .run()
      return result.meta?.changes
        ? json({ ok: true, leaseUntil: until })
        : fail(409, 'lease_lost', 'Lease expired or was replaced')
    }
    if (typeof input.id !== 'string' || typeof input.leaseToken !== 'string')
      return fail(
        400,
        'invalid_lease',
        'Submission id and lease token are required',
      )
    const result = cleanResult(input.result)
    if (!result) return fail(400, 'invalid_result', 'Result is invalid')
    await touchNode(env.DB, tokenHash)
    return (await finish(env.DB, input.id, input.leaseToken, result)) === 'ok'
      ? json({ ok: true })
      : fail(409, 'lease_lost', 'Lease expired or was replaced')
  } catch {
    return fail(
      503,
      'judge_unavailable',
      'Native queue is temporarily unavailable',
    )
  }
}
