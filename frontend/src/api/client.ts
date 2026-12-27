export class ApiError extends Error {
  constructor(message: string, public readonly status: number | null) {
    super(message);
    this.name = 'ApiError';
  }
}

const baseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '';

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!baseUrl) throw new ApiError('Set VITE_API_BASE_URL to connect to the backend.', null);
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('Unable to reach the backend.', null);
  }
  let data: unknown;
  try { data = await response.json(); }
  catch { throw new ApiError(response.ok ? 'Invalid JSON response.' : `Request failed (${response.status}).`, response.status); }
  if (!response.ok) {
    const body = data as { error?: { message?: string } } | null;
    throw new ApiError(body?.error?.message || `Request failed (${response.status}).`, response.status);
  }
  return data as T;
}
