export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`./api/${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const detail = body?.detail
    const message =
      typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
        ? detail
            .map(
              (item) =>
                typeof item === 'object' && item && 'msg' in item
                  ? String(item.msg)
                  : String(item),
            )
            .join(', ')
        : `Request failed (${response.status})`
    throw new Error(message)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}
