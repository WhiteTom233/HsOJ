import type { Env } from '../../core/types'
import { body, digest, fail, json } from '../../core/http'
import { readTestdata, scoreTestdataWithGroups, type Testdata } from '../../../shared/contracts/testdata'
import { streamJobJson, streamJobManifest } from '../problems/read-data'
import { parseFileIO, type FileIO } from '../../../shared/contracts/file-io'

const LEASE_MS = 10 * 60_000
const MAX_ATTEMPTS = 3
const LEGACY_NODE_ID = 'native-worker'
const NODE_HEADER = 'X-HsOJ-Node-Id'
function nodeId(req: Request): string | null {
  const id = req.headers.get(NODE_HEADER)
  if (id === null) return LEGACY_NODE_ID
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? `native-id-${id}` : null
}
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
type CaseResult = { verdict: Verdict; timeMs?: number; memoryKb?: number }
type JudgeResult = {
  verdict: Verdict
  score: number
  cases: CaseResult[]
  groups?: Array<{ name: string; score: number; maxScore: number; count: number }>
  message?: string
}
type TestCase = { input: string; expected: string; timeMs?: number; memoryMb?: number }
type Job = {
  protocolVersion: 1
  id: string
  leaseToken: string
  attempt: number
  leaseUntil: number
  profile: CompilerProfile
  source: string
  tests?: TestCase[]
  limits: { timeMs: number; memoryMb: number }
  testdata?: import('../../../shared/contracts/testdata').Testdata
  fileIO?: FileIO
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

type MachineStats = {
  workers: number | null
  cpuCores: number | null
  cpuModel: string | null
  memoryMiB: number | null
}
function machineStats(value: unknown): MachineStats | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const numeric = (x: unknown, max: number) =>
    typeof x === 'number' && Number.isSafeInteger(x) && x > 0 && x <= max
      ? x
      : null
  const cpuModel =
    typeof v.cpuModel === 'string' && v.cpuModel.trim().length > 0
      ? v.cpuModel.trim().slice(0, 120)
      : null
  return {
    workers: numeric(v.workers, 256),
    cpuCores: numeric(v.cpuCores, 4096),
    cpuModel,
    memoryMiB: numeric(v.memoryMiB, 16 * 1024 * 1024),
  }
}
async function touchNode(
  db: Env['DB'],
  id: string,
  tokenHash: string,
  stats?: MachineStats | null,
): Promise<number> {
  const stamp = Date.now()
  await db
    .prepare(
      "INSERT INTO nodes(id,name,token_hash,languages_json,created_by,created_at,last_seen_at,revoked_at,machine_json) VALUES(?,'HsOJ native worker',?,'[\"cpp-native\"]','system',?,?,NULL,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,last_seen_at=excluded.last_seen_at,machine_json=COALESCE(excluded.machine_json,nodes.machine_json)",
    )
    .bind(id, tokenHash, stampIso(), stamp, stats ? encode(stats) : null)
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
  onlineNodes: number
  queued: number
  running: number
  nodes: Array<{
    id: string
    workers: number | null
    cpuCores: number | null
    cpuModel: string | null
    memoryMiB: number | null
    running: number
    lastSeenAt: number
  }>
}> {
  await expireLeases(db)
  const cutoff = Date.now() - 90_000
  const [node, queued, rows, runningByNode] = await Promise.all([
    db
      .prepare(
        'SELECT MAX(last_seen_at) AS last_seen_at FROM nodes WHERE (id=? OR id LIKE ?) AND revoked_at IS NULL',
      )
      .bind(LEGACY_NODE_ID, 'native-id-%')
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
        'SELECT id,last_seen_at,machine_json FROM nodes WHERE (id=? OR id LIKE ?) AND revoked_at IS NULL AND last_seen_at>? ORDER BY id',
      )
      .bind(LEGACY_NODE_ID, 'native-id-%', cutoff)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT s.node_id,COUNT(*) AS n FROM submissions s JOIN problems p ON p.id=s.problem_id
      WHERE s.language='cpp-native' AND s.status='running' AND s.user_id!='__native_verify__'
      AND (s.scope='practice' AND s.batch_id IS NULL OR s.scope='batch' AND s.batch_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM batches b WHERE b.id=s.batch_id AND b.status IN ('queued','running') AND b.uploading=0))
      GROUP BY s.node_id`,
      )
      .all<Record<string, unknown>>(),
  ])
  const seen = Number(node?.last_seen_at)
  const lastSeenAt = Number.isFinite(seen) && seen > 0 ? seen : null
  const nodeRows = rows.results || []
  const onlineNodes = nodeRows.length
  const runningCounts = new Map(
    (runningByNode.results || []).map((row) => [
      String(row.node_id),
      count({ n: row.n }),
    ]),
  )
  const runningTotal = [...runningCounts.values()].reduce(
    (sum, n) => sum + n,
    0,
  )
  return {
    online: onlineNodes > 0,
    onlineNodes,
    lastSeenAt,
    queued: count(queued),
    running: runningTotal,
    nodes: nodeRows.map((r) => {
      let stats: MachineStats | null = null
      try {
        stats = machineStats(JSON.parse(String(r.machine_json || 'null')))
      } catch {
        /* legacy or malformed stats */
      }
      const cpuModel =
        stats?.cpuModel
          ?.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || null
      return {
        id: String(r.id),
        workers: stats?.workers ?? null,
        cpuCores: stats?.cpuCores ?? null,
        cpuModel,
        memoryMiB: stats?.memoryMiB ?? null,
        running: runningCounts.get(String(r.id)) ?? 0,
        lastSeenAt: Number(r.last_seen_at) || 0,
      }
    }),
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
  assetMode = false,
  fileIOMode = false,
  node: string,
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
  const leaseToken = crypto.randomUUID()
  const leaseUntil = stamp + LEASE_MS
  const row = await db
    .prepare(
      `UPDATE submissions SET status='running',attempts=attempts+1,lease_token=?,lease_until=?,node_id=?,updated_at=? WHERE id=(SELECT s.id
       FROM submissions s JOIN problems p ON p.id=s.problem_id
       WHERE s.language='cpp-native' AND s.status='queued' AND s.attempts<s.max_attempts AND s.cases_key IS NOT NULL
         AND s.user_id!='__native_verify__'
         AND (s.scope='practice' AND s.batch_id IS NULL OR
           s.scope='batch' AND s.batch_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM batches b WHERE b.id=s.batch_id AND b.status IN ('queued','running') AND b.uploading=0))
         AND (${profileClause}) AND (? OR json_extract(s.limits_json,'$.fileIO') IS NULL) ORDER BY s.created_at,s.id LIMIT 1) RETURNING id,user_id,source_key,cases_key,limits_json,standard,optimization,attempts`
    )
    .bind(leaseToken, leaseUntil, node, stampIso(), ...binds, fileIOMode ? 1 : 0)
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
  let testdata: Testdata
  try {
    testdata = readTestdata(await casesObj.json())
  } catch {
    testdata = null as unknown as Testdata
  }
  const caseCount = testdata?.groups.reduce((sum, group) => sum + group.cases.length, 0) || 0
  if (!testdata || caseCount < 1 || caseCount > 500) {
    await db
      .prepare(
        "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE id=? AND status='running' AND lease_token=?",
      )
      .bind(
        encode({ verdict: 'JE', score: 0, cases: [], message: 'Problem test data is invalid' }),
        stampIso(),
        row.id,
        leaseToken,
      )
      .run()
    return null
  }
  const tests: TestCase[] = []
  if (!assetMode) {
    const files = new Map(testdata.files.map((file) => [file.path, file.content]))
    for (const group of testdata.groups) {
      for (const test of group.cases) {
        const input = files.get(test.input)
        const expected = files.get(test.output)
        if (typeof input !== 'string' || typeof expected !== 'string') {
          await db
            .prepare(
              "UPDATE submissions SET status='finished',verdict='JE',score=0,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL WHERE id=? AND status='running' AND lease_token=?",
            )
            .bind(
              encode({ verdict: 'JE', score: 0, cases: [], message: 'Problem test data is invalid' }),
              stampIso(),
              row.id,
              leaseToken,
            )
            .run()
          return null
        }
        tests.push({
          input,
          expected,
          timeMs: test.timeMs ?? group.timeMs,
          memoryMb: test.memoryMb ?? group.memoryMb,
        })
      }
    }
  }
  let limits: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(row.limits_json || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      limits = parsed as Record<string, unknown>
  } catch {
    /* use bounded defaults */
  }
  const fileIO = parseFileIO(limits.fileIO)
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
    attempt: Number(row.attempts),
    leaseUntil,
    profile,
    source: await sourceObj.text(),
    ...(assetMode ? {} : { tests }),
    limits: { timeMs, memoryMb },
    ...(fileIO ? { fileIO } : {}),
    ...(assetMode || testdata.files.some((file) => file.chunks?.length)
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
      ...(Number.isFinite(Number(one.memoryKb))
        ? { memoryKb: Math.max(0, Math.min(2_147_483_647, Number(one.memoryKb))) }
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
  env: Env,
  id: string,
  leaseToken: string,
  clean: JudgeResult,
  node: string,
): Promise<'ok' | 'lost' | 'invalid'> {
  const row = await env.DB.prepare(
    "SELECT cases_key FROM submissions WHERE id=? AND language='cpp-native'",
  )
    .bind(id)
    .first<{ cases_key?: string | null }>()
  if (!row?.cases_key) return 'invalid'
  const casesObject = await env.BUCKET.get(row.cases_key)
  if (!casesObject) return 'invalid'
  let testdata: Testdata
  try {
    testdata = readTestdata(await casesObject.json())
  } catch {
    return 'invalid'
  }
  let authoritative: JudgeResult
  if (clean.verdict === 'CE' || clean.verdict === 'JE') {
    authoritative = { ...clean, score: 0 }
  } else {
    const expectedCases = testdata.groups.reduce((sum, group) => sum + group.cases.length, 0)
    if (clean.cases.length !== expectedCases) return 'invalid'
    const scoring = scoreTestdataWithGroups(testdata, clean.cases.map((item) => item.verdict === 'AC'))
    const firstFailure = clean.cases.find((item) => item.verdict !== 'AC')
    authoritative = {
      ...clean,
      score: scoring.score,
      groups: scoring.summaries,
      verdict: firstFailure?.verdict ?? 'AC',
    }
  }
  const stamp = Date.now()
  const finishMarker = 'finish:' + await digest(JSON.stringify([node, leaseToken]))
  const updated = await env.DB
    .prepare(
      "UPDATE submissions SET status='finished',verdict=?,score=?,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,node_id=NULL,last_error=? WHERE id=? AND language='cpp-native' AND status='running' AND node_id=? AND lease_token=? AND lease_until>=?",
    )
    .bind(
      authoritative.verdict,
      authoritative.score,
      encode(authoritative),
      stampIso(),
      finishMarker,
      id,
      node,
      leaseToken,
      stamp,
    )
    .run()
  if (updated.meta?.changes) return 'ok'
  const prior = await env.DB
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
    prior.result_json === encode(authoritative) &&
    prior.last_error === finishMarker
  )
    return 'ok'
  return 'lost'
}

async function nativeChunk(
  req: Request,
  env: Env,
  chunkId: string,
  nodeIdValue: string,
): Promise<Response> {
  const jobId = req.headers.get('X-HsOJ-Job') || ''
  const leaseToken = req.headers.get('X-HsOJ-Lease-Token') || ''
  if (!jobId || !leaseToken)
    return fail(400, 'invalid_lease', 'Job id and lease token are required')
  const node = await env.DB.prepare('SELECT revoked_at FROM nodes WHERE id=?')
    .bind(nodeIdValue)
    .first<{ revoked_at?: unknown }>()
  if (node?.revoked_at)
    return fail(403, 'node_revoked', 'Native worker node has been revoked')
  const row = await env.DB.prepare(
    "SELECT cases_key FROM submissions WHERE id=? AND language='cpp-native' AND status='running' AND node_id=? AND lease_token=? AND lease_until>=?",
  )
    .bind(jobId, nodeIdValue, leaseToken, Date.now())
    .first<{ cases_key?: string | null }>()
  if (!row?.cases_key)
    return fail(409, 'lease_lost', 'Lease expired or was replaced')
  const manifest = await env.BUCKET.get(row.cases_key)
  if (!manifest)
    return fail(404, 'testdata_missing', 'Test data is unavailable')
  let declaredBytes = 0
  try {
    const doc = readTestdata(await manifest.json())
    const reference = doc.files
      .flatMap((file) => file.chunks || [])
      .find((chunk) => chunk.id === chunkId)
    if (!reference)
      return fail(404, 'chunk_not_found', 'Chunk is not part of this submission')
    declaredBytes = reference.bytes
  } catch {
    return fail(500, 'testdata_invalid', 'Test data manifest is invalid')
  }
  const object = await env.BUCKET.get('testdata-parts/' + chunkId)
  if (!object)
    return fail(404, 'chunk_missing', 'Test data chunk is unavailable')
  const bytes = await object.arrayBuffer()
  if (bytes.byteLength !== declaredBytes)
    return fail(502, 'chunk_size_mismatch', 'Test data chunk size is invalid')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const sha256 = [...new Uint8Array(hash)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
  return new Response(bytes, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(bytes.byteLength),
      'x-hsoj-sha256': sha256,
      'cache-control': 'no-store',
    },
  })
}

/** Routes the authenticated native worker protocol. */
export async function handleJudge(
  req: Request,
  env: Env,
  path: string,
): Promise<Response> {
  const id = nodeId(req)
  if (!id) return fail(400, 'invalid_node_id', 'Node id is invalid')
  const chunkRoute = path.match(/^\/api\/native\/chunks\/([0-9a-f-]{36})$/i)
  const route = path.match(/^\/api\/native\/(heartbeat|poll|finish)$/)
  if (!route && !chunkRoute) return fail(404, 'not_found', 'Not found')
  if (chunkRoute) {
    if (req.method !== 'GET') return fail(405, 'method_not_allowed', 'GET required')
    if (!(await authorized(req, env)))
      return fail(401, 'native_auth_required', 'Valid native worker token required')
    try {
      return await nativeChunk(req, env, chunkRoute[1], id)
    } catch {
      return fail(503, 'judge_unavailable', 'Test-data chunk is temporarily unavailable')
    }
  }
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
      .bind(id)
      .first<{ revoked_at?: unknown }>()
    if (existingNode?.revoked_at)
      return fail(403, 'node_revoked', 'Native worker node has been revoked')
    const tokenHash = await digest(JSON.stringify([id, req.headers.get('X-HsOJ-Node') || '']))
    if (route[1] === 'poll') {
      const caps = input.capabilities
      const profiles =
        caps && typeof caps === 'object' && !Array.isArray(caps)
          ? (caps as Record<string, unknown>).profiles
          : null
      const features =
        caps && typeof caps === 'object' && !Array.isArray(caps)
          ? (caps as Record<string, unknown>).features
          : null
      const assetMode = Array.isArray(features) && features.includes('testdata-assets-v1')
      const fileIOMode = Array.isArray(features) && features.includes('file-io-v1')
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
      await touchNode(env.DB, id, tokenHash, machineStats(input.machine))
      const job = await claim(env.DB, env.BUCKET, acceptedProfiles, assetMode, fileIOMode, id)
      if (job?.testdata) {
        const iterator = assetMode
          ? streamJobManifest(job as unknown as Record<string, unknown>, job.testdata)
          : streamJobJson(env, job as unknown as Record<string, unknown>, job.testdata)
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
      await touchNode(env.DB, id, tokenHash, machineStats(input.machine))
      if (!hasLease) return json({ ok: true })
      const until = Date.now() + LEASE_MS
      const result = await env.DB.prepare(
        "UPDATE submissions SET lease_until=?,updated_at=? WHERE id=? AND language='cpp-native' AND status='running' AND node_id=? AND lease_token=? AND lease_until>=?",
      )
        .bind(
          until,
          stampIso(),
          input.id,
          id,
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
    await touchNode(env.DB, id, tokenHash, machineStats(input.machine))
    const finished = await finish(env, input.id, input.leaseToken, result, id)
    if (finished === 'invalid')
      return fail(400, 'invalid_result', 'Case results do not match the current test data')
    return finished === 'ok'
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
