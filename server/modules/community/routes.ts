import { body, fail, json } from '../../core/http'
import type { Env } from '../../core/types'
import { getActor } from '../auth/routes'

type Row = Record<string, unknown>
const uuid = (): string => crypto.randomUUID()
const iso = (): string => new Date().toISOString()
const cleanText = (value: unknown, max: number): string | null =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.trim().length <= max
    ? value.trim()
    : null
const owner = (actor: Awaited<ReturnType<typeof getActor>>) => !!actor?.isOwner
function postDto(
  row: Row,
  actor: Awaited<ReturnType<typeof getActor>>,
  replyCount: number,
) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    author: row.display_name || 'HsOJ 用户',
    createdAt: row.created_at,
    hidden: !!row.hidden_at,
    canEdit: owner(actor),
    canDelete: owner(actor),
    canModerate: owner(actor),
    replyCount,
  }
}
function replyDto(row: Row, actor: Awaited<ReturnType<typeof getActor>>) {
  return {
    id: row.id,
    content: row.content,
    author: row.display_name || 'HsOJ 用户',
    createdAt: row.created_at,
    hidden: !!row.hidden_at,
    canEdit: owner(actor),
    canDelete: owner(actor),
    canModerate: owner(actor),
  }
}
const missing = () => fail(404, 'not_found', 'Content not found')
const denied = () => fail(403, 'forbidden', 'This action is not allowed')
const noActor = () => fail(401, 'unauthenticated', 'Sign in is required')
async function loadPost(
  env: Env,
  id: string,
  actor: Awaited<ReturnType<typeof getActor>>,
) {
  const row = await env.DB.prepare(
    `SELECT p.*, u.display_name, p.hidden_at AS parent_hidden FROM community_posts p LEFT JOIN users u ON u.id=p.author_id WHERE p.id=? AND p.kind='discussion' AND p.deleted_at IS NULL`,
  )
    .bind(id)
    .first<Row>()
  if (!row || (row.hidden_at && !owner(actor))) return null
  const count = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM community_replies WHERE post_id=? AND deleted_at IS NULL AND hidden_at IS NULL',
  )
    .bind(id)
    .first<{ n: number }>()
  return { row, count: Number(count?.n || 0) }
}
async function parse(req: Request) {
  try {
    return await body(req)
  } catch {
    return null
  }
}

export async function handleCommunity(
  req: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  // Blogs were removed; only discussion routes are recognized.
  const match = path.match(
    /^\/api\/discussions(?:\/([^/]+))?(?:\/replies(?:\/([^/]+))?)?(?:\/(edit|delete|visibility))?$/,
  )
  if (!match) return null
  const id = match[1] || '',
    replyId = match[2] || '',
    action = match[3] || ''
  if (
    (id && !/^[0-9a-f-]{36}$/i.test(id)) ||
    (replyId && !/^[0-9a-f-]{36}$/i.test(replyId))
  )
    return missing()
  const actor = await getActor(req, env)
  const url = new URL(req.url)
  if (!id && req.method === 'GET') {
    const offset = Math.max(
      0,
      Math.min(100000, Number(url.searchParams.get('offset') || 0) || 0),
    )
    const limit = Math.max(
      1,
      Math.min(50, Number(url.searchParams.get('limit') || 20) || 20),
    )
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120)
    const hiddenClause = owner(actor) ? '' : ' AND p.hidden_at IS NULL'
    const queryClause = q ? ' AND (p.title LIKE ? OR p.content LIKE ?)' : ''
    const values: unknown[] = []
    if (q) values.push(`%${q}%`, `%${q}%`)
    values.push(limit + 1, offset)
    const rows =
      (
        await env.DB.prepare(
          `SELECT p.*, u.display_name, (SELECT COUNT(*) FROM community_replies r WHERE r.post_id=p.id AND r.deleted_at IS NULL AND r.hidden_at IS NULL) AS reply_count FROM community_posts p LEFT JOIN users u ON u.id=p.author_id WHERE p.kind='discussion' AND p.deleted_at IS NULL${hiddenClause}${queryClause} ORDER BY p.created_at DESC LIMIT ? OFFSET ?`,
        )
          .bind(...values)
          .all<Row>()
      ).results || []
    return json({
      posts: rows
        .slice(0, limit)
        .map((r) => postDto(r, actor, Number(r.reply_count || 0))),
      nextOffset: rows.length > limit ? offset + limit : null,
    })
  }
  if (!id && req.method === 'POST') {
    if (!actor) return noActor()
    const input = await parse(req)
    if (!input) return fail(400, 'bad_request', 'Invalid JSON body')
    const title = cleanText(input.title, 200),
      content = cleanText(input.content, 50000)
    if (!title || !content)
      return fail(400, 'invalid_content', 'Title and content are required')
    const now = iso(),
      postId = uuid()
    await env.DB.prepare(
      'INSERT INTO community_posts(id,kind,title,content,author_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    )
      .bind(postId, 'discussion', title, content, actor.userId, now, now)
      .run()
    return json(
      {
        post: {
          id: postId,
          title,
          content,
          author: actor.displayName,
          createdAt: now,
          hidden: false,
          canEdit: owner(actor),
          canDelete: owner(actor),
          canModerate: owner(actor),
          replyCount: 0,
        },
      },
      201,
    )
  }
  if (!id) return null
  if (req.method === 'GET' && !action && !replyId) {
    const found = await loadPost(env, id, actor)
    if (!found) return missing()
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0)
    const limit = Math.max(
      1,
      Math.min(100, Number(url.searchParams.get('limit') || 50) || 50),
    )
    const rows =
      (
        await env.DB.prepare(
          `SELECT r.*, u.display_name, ? AS parent_hidden FROM community_replies r LEFT JOIN users u ON u.id=r.author_id WHERE r.post_id=? AND r.deleted_at IS NULL AND (?=1 OR r.hidden_at IS NULL) ORDER BY r.created_at LIMIT ? OFFSET ?`,
        )
          .bind(
            found.row.hidden_at ? 1 : 0,
            id,
            owner(actor) ? 1 : 0,
            limit + 1,
            offset,
          )
          .all<Row>()
      ).results || []
    return json({
      post: postDto(found.row, actor, found.count),
      replies: rows.slice(0, limit).map((r) => replyDto(r, actor)),
      nextOffset: rows.length > limit ? offset + limit : null,
    })
  }
  if (path.endsWith('/replies') && req.method === 'POST') {
    if (!actor) return noActor()
    const found = await loadPost(env, id, actor)
    if (!found || found.row.hidden_at) return missing()
    const input = await parse(req)
    if (!input) return fail(400, 'bad_request', 'Invalid JSON body')
    const content = cleanText(input.content, 30000)
    if (!content) return fail(400, 'invalid_content', 'Content is required')
    const now = iso(),
      rid = uuid()
    await env.DB.prepare(
      'INSERT INTO community_replies(id,post_id,content,author_id,created_at,updated_at) VALUES(?,?,?,?,?,?)',
    )
      .bind(rid, id, content, actor.userId, now, now)
      .run()
    return json(
      {
        reply: {
          id: rid,
          content,
          author: actor.displayName,
          createdAt: now,
          hidden: false,
          canEdit: owner(actor),
          canDelete: owner(actor),
          canModerate: owner(actor),
        },
      },
      201,
    )
  }
  if (replyId) {
    const row = await env.DB.prepare(
      `SELECT r.*,u.display_name,r.hidden_at AS parent_hidden,p.hidden_at AS post_hidden,p.deleted_at AS post_deleted FROM community_replies r JOIN community_posts p ON p.id=r.post_id LEFT JOIN users u ON u.id=r.author_id WHERE r.id=? AND r.post_id=? AND r.deleted_at IS NULL AND p.kind='discussion' AND p.deleted_at IS NULL`,
    )
      .bind(replyId, id)
      .first<Row>()
    if (
      !row ||
      ((row.hidden_at || row.parent_hidden || row.post_hidden) && !owner(actor))
    )
      return missing()
    if (!action && req.method === 'GET') return missing()
    if (
      req.method !== 'POST' ||
      !['edit', 'delete', 'visibility'].includes(action)
    )
      return null
    if (!actor) return noActor()
    if (!actor.isOwner) return denied()
    if (action === 'visibility') {
      const input = await parse(req)
      if (!input || typeof input.hidden !== 'boolean')
        return fail(400, 'bad_request', 'hidden must be a boolean')
      await env.DB.prepare(
        'UPDATE community_replies SET hidden_at=?,hidden_by=? WHERE id=?',
      )
        .bind(
          input.hidden ? Date.now() : null,
          input.hidden ? actor.userId : null,
          replyId,
        )
        .run()
      return json({ ok: true })
    }
    if (action === 'delete') {
      await env.DB.prepare(
        'UPDATE community_replies SET deleted_at=? WHERE id=? AND deleted_at IS NULL',
      )
        .bind(Date.now(), replyId)
        .run()
      return json({ ok: true })
    }
    const input = await parse(req)
    if (!input) return fail(400, 'bad_request', 'Invalid JSON body')
    const content = cleanText(input.content, 30000)
    if (!content) return fail(400, 'invalid_content', 'Content is required')
    await env.DB.prepare(
      'UPDATE community_replies SET content=?,updated_at=? WHERE id=?',
    )
      .bind(content, iso(), replyId)
      .run()
    return json({ ok: true })
  }
  const found = await loadPost(env, id, actor)
  if (!found) return missing()
  if (
    req.method !== 'POST' ||
    !['edit', 'delete', 'visibility'].includes(action)
  )
    return null
  if (!actor) return noActor()
  if (!actor.isOwner) return denied()
  if (action === 'visibility') {
    const input = await parse(req)
    if (!input || typeof input.hidden !== 'boolean')
      return fail(400, 'bad_request', 'hidden must be a boolean')
    await env.DB.prepare(
      'UPDATE community_posts SET hidden_at=?,hidden_by=? WHERE id=?',
    )
      .bind(
        input.hidden ? Date.now() : null,
        input.hidden ? actor.userId : null,
        id,
      )
      .run()
    return json({ ok: true })
  }
  if (action === 'delete') {
    await env.DB.prepare(
      'UPDATE community_posts SET deleted_at=? WHERE id=? AND deleted_at IS NULL',
    )
      .bind(Date.now(), id)
      .run()
    return json({ ok: true })
  }
  const input = await parse(req)
  if (!input) return fail(400, 'bad_request', 'Invalid JSON body')
  const title = cleanText(input.title, 200),
    content = cleanText(input.content, 50000)
  if (!title || !content)
    return fail(400, 'invalid_content', 'Title and content are required')
  await env.DB.prepare(
    'UPDATE community_posts SET title=?,content=?,updated_at=? WHERE id=?',
  )
    .bind(title, content, iso(), id)
    .run()
  return json({ ok: true })
}
