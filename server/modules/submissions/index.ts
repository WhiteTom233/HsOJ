import type { Env } from '../../core/types'
import { body, digest, fail, json } from '../../core/http'
import { optimizations, standards } from '../../../shared/contracts/compiler'
import { MAX_SOURCE_BYTES } from '../../../shared/contracts/limits'
import {
  readTestdata,
  scoreTestdataWithGroups,
} from '../../../shared/contracts/testdata'
import { getActor } from '../auth/routes'
import { matchesChunkedText } from '../problems/read-data'

const MAX_PENDING = 1000
const MAX_USER_PENDING = 10
const safeResult = (text: unknown) => {
  if (typeof text !== 'string') return null
  try {
    const raw = JSON.parse(text)
    if (!raw || typeof raw !== 'object') return null
    return {
      ...(typeof raw.verdict === 'string' ? { verdict: raw.verdict } : {}),
      ...(Number.isFinite(Number(raw.score))
        ? { score: Number(raw.score) }
        : {}),
      ...(Array.isArray(raw.groups)
        ? {
            groups: raw.groups
              .slice(0, 100)
              .flatMap((g: Record<string, unknown>) =>
                g &&
                typeof g.name === 'string' &&
                g.name.length <= 120 &&
                Number.isFinite(g.score) &&
                Number(g.score) >= 0 &&
                Number.isFinite(g.maxScore) &&
                Number(g.maxScore) >= 0 &&
                Number.isSafeInteger(g.count) &&
                Number(g.count) >= 0
                  ? [
                      {
                        name: g.name,
                        score: Number(g.score),
                        maxScore: Number(g.maxScore),
                        count: Number(g.count),
                      },
                    ]
                  : [],
              ),
          }
        : {}),
      cases: Array.isArray(raw.cases)
        ? raw.cases.slice(0, 500).map((item: Record<string, unknown>) => ({
            ...(typeof item?.verdict === 'string'
              ? { verdict: item.verdict }
              : {}),
            ...(Number.isFinite(Number(item?.timeMs))
              ? { timeMs: Number(item.timeMs) }
              : {}),
            ...(Number.isFinite(Number(item?.memoryKb))
              ? { memoryKb: Number(item.memoryKb) }
              : {}),
          }))
        : [],
    }
  } catch {
    return null
  }
}

const summary = (
  row: Record<string, unknown>,
  source?: string,
  canDownload?: boolean,
) => ({
  id: row.id,
  problem: row.problem_slug,
  problemTitle: row.problem_title,
  language: row.language,
  standard: row.standard,
  optimization: row.optimization,
  status: row.status,
  verdict: row.verdict,
  score: row.score,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  result: safeResult(row.result_json),
  ...(source !== undefined ? { source } : {}),
  ...(canDownload !== undefined ? { canDownload } : {}),
})

type SubmissionActor = Awaited<ReturnType<typeof getActor>>

async function loadSubmissionDetail(
  env: Env,
  id: string,
): Promise<Record<string, unknown> | null> {
  return env.DB.prepare(
    `SELECT s.*,p.slug AS problem_slug,p.title AS problem_title
     FROM submissions s JOIN problems p ON p.id=s.problem_id
     WHERE s.id=? AND s.scope='practice' AND s.batch_id IS NULL AND s.user_id!='__native_verify__'`,
  )
    .bind(id)
    .first<Record<string, unknown>>()
}

function canReadSubmission(row: Record<string, unknown> | null): boolean {
  return !!row
}

async function readAuthorizedSubmission(
  env: Env,
  id: string,
  actor: SubmissionActor,
  options: { sourceBytes: boolean },
): Promise<{
  row: Record<string, unknown>
  source: string | ArrayBuffer
} | null> {
  const row = await loadSubmissionDetail(env, id)
  if (!canReadSubmission(row) || typeof row!.source_key !== 'string')
    return null
  const object = await env.BUCKET.get(String(row!.source_key))
  const source = object
    ? options.sourceBytes
      ? await object.arrayBuffer()
      : await object.text()
    : options.sourceBytes
      ? null
      : ''
  const refreshed = await loadSubmissionDetail(env, id)
  if (
    !canReadSubmission(refreshed) ||
    refreshed?.source_key !== row!.source_key ||
    source === null
  )
    return null
  return { row: refreshed!, source }
}

async function joined(env: Env, id: string) {
  return env.DB.prepare(
    `SELECT s.*,p.slug AS problem_slug,p.title AS problem_title
       FROM submissions s JOIN problems p ON p.id=s.problem_id
       WHERE s.id=? AND s.scope='practice' AND s.batch_id IS NULL`,
  )
    .bind(id)
    .first<Record<string, unknown>>()
}

async function sourceFor(env: Env, row: Record<string, unknown>) {
  if (typeof row.source_key !== 'string') return ''
  return (await env.BUCKET.get(row.source_key))?.text() ?? ''
}

async function replayPractice(
  env: Env,
  id: string,
  uid: string,
  actor: Awaited<ReturnType<typeof getActor>>,
): Promise<Response | null> {
  const row = await joined(env, id)
  if (!row) return null
  if (row.user_id !== uid || row.scope !== 'practice' || row.batch_id != null)
    return fail(404, 'not_found', 'Submission not found')
  return json({ submission: summary(row, await sourceFor(env, row)) })
}

type OutputResult = {
  verdict: string
  score: number
  groups?: ReturnType<typeof scoreTestdataWithGroups>['summaries']
  cases: { verdict: string }[]
}

async function judgeOutput(
  source: string,
  casesKey: string,
  env: Env,
): Promise<OutputResult> {
  let answer: unknown
  try {
    answer = JSON.parse(source)
  } catch {
    return { verdict: 'WA', score: 0, cases: [] }
  }
  try {
    const object = await env.BUCKET.get(casesKey)
    if (!object) return { verdict: 'JE', score: 0, cases: [] }
    const doc = readTestdata(await object.json())
    const tests = doc.groups.flatMap((group) => group.cases)
    if (tests.length === 0) return { verdict: 'JE', score: 0, cases: [] }
    const outputs =
      tests.length === 1 && typeof answer === 'string' ? [answer] : answer
    if (
      !Array.isArray(outputs) ||
      outputs.length !== tests.length ||
      outputs.some((value) => typeof value !== 'string')
    )
      return {
        verdict: 'WA',
        score: 0,
        cases: tests.map(() => ({ verdict: 'WA' })),
      }
    const judged: { verdict: string }[] = []
    for (const [i, test] of tests.entries()) {
      const file = doc.files.find((item) => item.path === test.output)
      judged.push({
        verdict:
          file && (await matchesChunkedText(env, file, outputs[i]))
            ? 'AC'
            : 'WA',
      })
    }
    const scored = scoreTestdataWithGroups(
      doc,
      judged.map((item) => item.verdict === 'AC'),
    )
    return {
      verdict: scored.score === 100 ? 'AC' : 'WA',
      score: scored.score,
      groups: scored.summaries,
      cases: judged,
    }
  } catch {
    return { verdict: 'JE', score: 0, cases: [] }
  }
}

export async function handleSubmissions(
  req: Request,
  env: Env,
  path: string,
): Promise<Response> {
  const method = req.method.toUpperCase()
  const actor = await getActor(req, env)
  if (path === '/api/submissions' && method === 'POST') {
    const uid = actor?.authId || ''
    if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
    let b: Record<string, unknown>
    try {
      b = await body(req)
    } catch {
      return fail(400, 'bad_request', 'Invalid request body')
    }

    if (
      Object.hasOwn(b, 'scope') ||
      Object.hasOwn(b, 'contestId') ||
      Object.hasOwn(b, 'contest_id') ||
      new URL(req.url).searchParams.has('scope') ||
      new URL(req.url).searchParams.has('contestId') ||
      new URL(req.url).searchParams.has('contest_id')
    )
      return fail(
        400,
        'invalid_submission',
        'Practice submissions do not accept scope or contest fields',
      )
    const language = b.language
    const outputOnly = language === 'output-only'
    const standard =
      b.standard === undefined && language === 'cpp-native'
        ? 'c++17'
        : b.standard
    const optimization =
      b.optimization === undefined && language === 'cpp-native'
        ? '-O2'
        : b.optimization
    if (
      (!outputOnly && language !== 'cpp-native') ||
      typeof b.problem !== 'string' ||
      typeof b.source !== 'string' ||
      !b.source.length ||
      (outputOnly
        ? b.source.length > 200000
        : new TextEncoder().encode(b.source).byteLength > MAX_SOURCE_BYTES) ||
      (!outputOnly &&
        (!standards.includes(standard as never) ||
          !optimizations.includes(optimization as never)))
    )
      return fail(
        400,
        'invalid_submission',
        'Language, compiler options, or source is invalid',
      )

    const key =
      (req.headers.get('idempotency-key') || '').trim().slice(0, 120) || null
    const payloadHash = await digest(
      JSON.stringify({
        problem: b.problem,
        language,
        source: b.source,
        standard: b.standard,
        optimization: b.optimization,
      }),
    )
    if (key) {
      const prior = await env.DB.prepare(
        'SELECT id,idempotency_payload_hash FROM submissions WHERE user_id=? AND idempotency_key=?',
      )
        .bind(uid, key)
        .first<Record<string, unknown>>()
      if (prior) {
        if (
          prior.idempotency_payload_hash &&
          prior.idempotency_payload_hash !== payloadHash
        )
          return fail(
            409,
            'idempotency_conflict',
            'Idempotency key was used with a different request',
          )
        return (
          (await replayPractice(env, String(prior.id), uid, actor)) ??
          fail(404, 'not_found', 'Submission not found')
        )
      }
    }

    const problem = await env.DB.prepare(
      'SELECT id,slug,title,kind,cases_key,limits_json FROM problems WHERE slug=?',
    )
      .bind(b.problem)
      .first<Record<string, unknown>>()
    if (!problem) return fail(404, 'not_found', 'Problem not found')
    try {
      const limits = JSON.parse(String(problem.limits_json || '{}')) as Record<
        string,
        unknown
      >
      if (limits.hasTestdata === false)
        return fail(400, 'testdata_missing', '这道题还没有测试数据')
    } catch {
      /* Older problem records do not carry the testdata marker. */
    }
    if (outputOnly !== (problem.kind === 'output-only'))
      return fail(
        400,
        'language_not_allowed',
        'Language is not enabled for this problem',
      )

    let state: Record<string, unknown> = {}
    try {
      state = JSON.parse(String(problem.limits_json || '{}'))
    } catch {
      /* use defaults */
    }
    const limitsSnapshot = {
      timeMs: Number.isFinite(Number(state.timeMs))
        ? Number(state.timeMs)
        : undefined,
      memoryMb: Number.isFinite(Number(state.memoryMb))
        ? Number(state.memoryMb)
        : undefined,
      ...(state.fileIO ? { fileIO: state.fileIO } : {}),
    }

    const id = crypto.randomUUID()
    const stamp = new Date().toISOString()
    const sourceKey = `submissions/${uid}/${id}/source`
    const casesKey = String(problem.cases_key)
    const outputResult = outputOnly
      ? await judgeOutput(b.source, casesKey, env)
      : null
    await env.BUCKET.put(sourceKey, b.source, {
      httpMetadata: { contentType: 'text/plain; charset=utf-8' },
    })
    try {
      const inserted = await env.DB.prepare(
        `INSERT INTO submissions(id,user_id,problem_id,language,source_key,status,idempotency_key,idempotency_payload_hash,verdict,score,result_json,created_at,updated_at,max_attempts,standard,optimization,scope,batch_id,cases_key,limits_json)
         SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,3,?,?,'practice',NULL,?,?
         WHERE EXISTS(SELECT 1 FROM problems p WHERE p.id=? AND p.cases_key=? AND json_extract(p.limits_json,'$.hasTestdata') IS NOT 0)
           AND (?='output-only' OR ((SELECT COUNT(*) FROM submissions WHERE language='cpp-native' AND status='queued' AND scope='practice' AND batch_id IS NULL)<?
           AND (SELECT COUNT(*) FROM submissions WHERE user_id=? AND language='cpp-native' AND status='queued')<?))`,
      )
        .bind(
          id,
          uid,
          problem.id,
          language,
          sourceKey,
          outputOnly ? 'finished' : 'queued',
          key,
          payloadHash,
          outputResult?.verdict ?? null,
          outputResult?.score ?? null,
          outputResult ? JSON.stringify(outputResult) : null,
          stamp,
          stamp,
          outputOnly ? 'c++17' : standard,
          outputOnly ? '-O2' : optimization,
          casesKey,
          JSON.stringify(limitsSnapshot),
          problem.id,
          casesKey,
          language,
          MAX_PENDING,
          uid,
          MAX_USER_PENDING,
        )
        .run()
      if (!inserted.meta?.changes) {
        const committed = await env.DB.prepare(
          'SELECT id FROM submissions WHERE id=?',
        )
          .bind(id)
          .first<Record<string, unknown>>()
        if (committed)
          return (
            (await replayPractice(env, id, uid, actor)) ??
            fail(500, 'storage_error', 'Submission could not be saved')
          )
        if (key) {
          const prior = await env.DB.prepare(
            'SELECT id,idempotency_payload_hash FROM submissions WHERE user_id=? AND idempotency_key=?',
          )
            .bind(uid, key)
            .first<Record<string, unknown>>()
          if (prior) {
            if (
              prior.idempotency_payload_hash &&
              prior.idempotency_payload_hash !== payloadHash
            )
              return fail(
                409,
                'idempotency_conflict',
                'Idempotency key was used with a different request',
              )
            const replay = await replayPractice(
              env,
              String(prior.id),
              uid,
              actor,
            )
            if (replay) return replay
          }
        }
        await env.BUCKET.delete(sourceKey)
        return fail(429, 'queue_full', 'Native judging queue is full')
      }
    } catch {
      const committed = await env.DB.prepare(
        'SELECT id FROM submissions WHERE id=?',
      )
        .bind(id)
        .first<Record<string, unknown>>()
      if (committed)
        return (
          (await replayPractice(env, id, uid, actor)) ??
          fail(500, 'storage_error', 'Submission could not be saved')
        )
      if (key) {
        const prior = await env.DB.prepare(
          'SELECT id,idempotency_payload_hash FROM submissions WHERE user_id=? AND idempotency_key=?',
        )
          .bind(uid, key)
          .first<Record<string, unknown>>()
        if (prior) {
          if (
            prior.idempotency_payload_hash &&
            prior.idempotency_payload_hash !== payloadHash
          )
            return fail(
              409,
              'idempotency_conflict',
              'Idempotency key was used with a different request',
            )
          const replay = await replayPractice(env, String(prior.id), uid, actor)
          if (replay) return replay
        }
      }
      await env.BUCKET.delete(sourceKey)
      return fail(500, 'storage_error', 'Submission could not be saved')
    }
    const row = await joined(env, id)
    return json({ submission: summary(row!, await sourceFor(env, row!)) }, 201)
  }

  if (path === '/api/submissions' && method === 'GET') {
    const url = new URL(req.url)
    if (
      url.searchParams.has('scope') ||
      url.searchParams.has('contestId') ||
      url.searchParams.has('contest_id')
    )
      return fail(
        400,
        'invalid_scope',
        'Only practice submissions are supported',
      )
    const rawOffset = url.searchParams.get('offset')
    const rawLimit = url.searchParams.get('limit')
    const offset =
      rawOffset === null ? 0 : /^\d+$/.test(rawOffset) ? Number(rawOffset) : NaN
    const limitValue =
      rawLimit === null ? 50 : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limitValue) ||
      limitValue < 1
    )
      return fail(
        400,
        'invalid_pagination',
        'Offset and limit must be integers',
      )
    const limit = Math.min(100, limitValue)
    const authorId = url.searchParams.get('authorId')
    const id = url.searchParams.get('id')
    const filters: string[] = []
    const binds: unknown[] = []
    if (authorId !== null) {
      filters.push('s.user_id=(SELECT u.auth_id FROM users u WHERE u.id=?)')
      binds.push(authorId)
    }
    if (id) {
      filters.push('s.id=?')
      binds.push(id)
    }
    const rows = await env.DB.prepare(
      `SELECT s.*,p.slug AS problem_slug,p.title AS problem_title
       FROM submissions s JOIN problems p ON p.id=s.problem_id
       WHERE s.batch_id IS NULL AND s.user_id!='__native_verify__'
         AND s.scope='practice' ${filters.length ? `AND ${filters.join(' AND ')}` : ''}
       ORDER BY s.created_at DESC,s.id LIMIT ? OFFSET ?`,
    )
      .bind(...binds, limit + 1, offset)
      .all<Record<string, unknown>>()
    const items = rows.results ?? []
    return json({
      submissions: items.slice(0, limit).map((row) => summary(row)),
      nextOffset: items.length > limit ? offset + limit : null,
    })
  }

  const match = path.match(/^\/api\/submissions\/([\w-]+)$/)
  if (match && method === 'GET') {
    const detail = await readAuthorizedSubmission(env, match[1], actor, {
      sourceBytes: false,
    })
    if (!detail) return fail(404, 'not_found', 'Submission not found')
    const canDownload = detail.row.scope === 'practice'
    return json({
      submission: summary(detail.row, detail.source as string, canDownload),
    })
  }
  const sourceMatch = path.match(/^\/api\/submissions\/([\w-]+)\/source$/)
  if (sourceMatch && method === 'GET') {
    const detail = await readAuthorizedSubmission(env, sourceMatch[1], actor, {
      sourceBytes: true,
    })
    if (!detail) return fail(404, 'not_found', 'Submission source not found')
    return new Response(detail.source as ArrayBuffer, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${detail.row.language === 'output-only' ? 'submission-answer.txt' : 'submission-source.txt'}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  return fail(404, 'not_found', 'API route not found')
}
