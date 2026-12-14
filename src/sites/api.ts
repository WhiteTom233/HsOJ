export function apiError(data: unknown, fallback: string) {
  if (!data || typeof data !== 'object' || !('error' in data)) return fallback
  const error = data.error
  if (typeof error === 'string') return error
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  )
    return error.message
  return fallback
}

export async function apiRequest<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(
    path.startsWith('/api/')
      ? path
      : `/api${path.startsWith('/') ? path : `/${path}`}`,
    {
      credentials: 'same-origin',
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body === undefined
          ? {}
          : { 'Content-Type': 'application/json' }),
        ...init.headers,
      },
    },
  )
  const data: unknown = await response.json().catch(() => ({}))
  if (!response.ok)
    throw new Error(apiError(data, `请求失败 (${response.status})`))
  return data as T
}
