import { body, fail, json, userId } from '../../core/http'
import type { Env } from '../../core/types'

export type Actor = {
  userId: string
  authId: string
  displayName: string
  isOwner: boolean
}
type UserRow = { id: string; auth_id: string; display_name: string }
const byRequest = new WeakMap<Request, Promise<Actor | null>>()

const ownerIdentity = (req: Request, env: Env, uid: string): boolean => {
  const configuredId = (env.OWNER_ID || '').trim()
  const configuredEmail = (env.OWNER_EMAIL || '').trim().toLowerCase()
  const email = (req.headers.get('oai-authenticated-user-email') || '')
    .trim()
    .toLowerCase()
  return (
    !!uid &&
    (configuredId
      ? uid === configuredId
      : !!configuredEmail && email === configuredEmail)
  )
}

/** Resolve verified platform identity into a per-request site actor. */
export function getActor(req: Request, env: Env): Promise<Actor | null> {
  const cached = byRequest.get(req)
  if (cached) return cached
  const result = resolveActor(req, env)
  byRequest.set(req, result)
  return result
}

async function resolveActor(req: Request, env: Env): Promise<Actor | null> {
  const authId = userId(req)
  if (!authId) return null
  let row = await env.DB.prepare(
    'SELECT id, auth_id, display_name FROM users WHERE auth_id=?',
  )
    .bind(authId)
    .first<UserRow>()
  if (!row) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO users (id, auth_id, display_name, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())',
    )
      .bind(
        crypto.randomUUID(),
        authId,
        `用户-${crypto.randomUUID().slice(0, 6)}`,
      )
      .run()
    row = await env.DB.prepare(
      'SELECT id, auth_id, display_name FROM users WHERE auth_id=?',
    )
      .bind(authId)
      .first<UserRow>()
  }
  if (!row) return null
  return {
    userId: row.id,
    authId: row.auth_id,
    displayName: row.display_name,
    isOwner: ownerIdentity(req, env, authId),
  }
}

const publicActor = (a: Actor) => ({
  userId: a.userId,
  displayName: a.displayName,
  isOwner: a.isOwner,
})

export async function handleAuth(
  req: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path === '/api/me' && req.method === 'GET') {
    const actor = await getActor(req, env)
    return actor
      ? json(publicActor(actor))
      : fail(401, 'unauthenticated', 'Sign in is required')
  }
  if (path === '/api/me' && req.method === 'POST') {
    const actor = await getActor(req, env)
    if (!actor) return fail(401, 'unauthenticated', 'Sign in is required')
    const input = await body(req)
    if (
      typeof input.displayName !== 'string' ||
      !input.displayName.trim() ||
      input.displayName.trim().length > 40 ||
      /[\u0000-\u001f]/.test(input.displayName)
    )
      return fail(
        400,
        'invalid_display_name',
        'Display name must be 1 to 40 characters',
      )
    const name = input.displayName.trim()
    await env.DB.prepare(
      'UPDATE users SET display_name=?, updated_at=unixepoch() WHERE id=?',
    )
      .bind(name, actor.userId)
      .run()
    return json(publicActor({ ...actor, displayName: name }))
  }
  return null
}
