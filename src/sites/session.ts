import { ref } from 'vue'

export interface Viewer {
  userId: string
  displayName: string
  isOwner: boolean
}

export const viewer = ref<Viewer | null>(null)
let sessionRequest: Promise<Viewer | null> | undefined

export async function loadSession(force = false): Promise<Viewer | null> {
  if (force) sessionRequest = undefined
  if (!sessionRequest)
    sessionRequest = fetch('/api/me', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(async (response) => {
        if (response.status === 401 || response.status === 403) return null
        if (!response.ok)
          throw new Error(`Session request failed (${response.status})`)
        const user = (await response.json()) as Partial<Viewer> | null
        return user &&
          typeof user.userId === 'string' &&
          typeof user.displayName === 'string' &&
          typeof user.isOwner === 'boolean'
          ? {
              userId: user.userId,
              displayName: user.displayName,
              isOwner: user.isOwner,
            }
          : null
      })
      .catch(() => null)
      .then((user) => {
        viewer.value = user
        return user
      })
  return sessionRequest
}

export function signInUrl(path = '/home'): string {
  const safe =
    path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')
      ? path
      : '/home'
  return `/signin-with-chatgpt?return_to=${encodeURIComponent(safe)}`
}
