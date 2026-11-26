'use client'

/** Browser client for the Floorline API through the same-origin `/api` proxy. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly data: Record<string, unknown> | null = null,
  ) {
    super(message)
  }
}

let bearer: string | null = null

/** The Mini App and the demo authenticate with a bearer token held in memory instead of a cookie. */
export function setBearer(token: string | null): void {
  bearer = token
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = init.method ?? 'GET'
  const headers: Record<string, string> = {}
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (method !== 'GET') headers['x-floorline-csrf'] = '1'
  if (bearer) headers.authorization = `Bearer ${bearer}`
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
      signal: init.signal,
    })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach Floorline. Check your connection and try again.')
  }
  const json = (await res.json().catch(() => null)) as {
    data?: T
    meta?: unknown
    error?: { code: string; message: string; details?: Record<string, unknown> }
  } | null
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code ?? 'SERVICE_UNAVAILABLE',
      json?.error?.message ?? 'Request failed',
      json?.error?.details ?? {},
      (json?.data as Record<string, unknown>) ?? null,
    )
  }
  return json?.data as T
}

export async function apiPage<T>(path: string): Promise<{ items: T; nextCursor: string | null }> {
  const headers: Record<string, string> = bearer ? { authorization: `Bearer ${bearer}` } : {}
  const res = await fetch(`/api${path}`, { headers, credentials: 'same-origin' })
  const json = (await res.json().catch(() => null)) as {
    data?: T
    meta?: { nextCursor?: string | null }
    error?: { code: string; message: string }
  } | null
  if (!res.ok)
    throw new ApiError(
      res.status,
      json?.error?.code ?? 'SERVICE_UNAVAILABLE',
      json?.error?.message ?? 'Request failed',
    )
  return { items: json?.data as T, nextCursor: json?.meta?.nextCursor ?? null }
}

export const fetcher = <T>(path: string) => api<T>(path)

export function mutationId(): string {
  return `web_${crypto.randomUUID().replaceAll('-', '')}`
}
