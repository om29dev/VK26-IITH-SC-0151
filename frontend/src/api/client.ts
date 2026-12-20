/**
 * The one way the dashboard talks to the backend. Every request goes through
 * here so the base address (VITE_API_URL) is set in a single place.
 */
import { API_BASE, WS_URL } from '../constants/api';
import { handleSimulatedApi } from '../simulation/simEngine';

export { API_BASE, WS_URL };

export type QueryValue = string | number | boolean | null | undefined;

/** Full backend URL for a path, with any defined query values appended. */
export function apiUrl(path: string, query?: Record<string, QueryValue>): string {
  const url = `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  if (!qs) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${qs}`;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** FastAPI puts the reason in `detail`, either as text or as a list of field errors. */
export function errorDetail(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback;
  const { detail, message } = body as { detail?: unknown; message?: unknown };
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .map((d) => (d && typeof d === 'object' && typeof (d as { msg?: unknown }).msg === 'string' ? (d as { msg: string }).msg : null))
      .filter((m): m is string => Boolean(m));
    if (parts.length) return parts.join('; ');
  }
  if (typeof message === 'string' && message.trim()) return message;
  return fallback;
}

interface RequestOptions extends RequestInit {
  query?: Record<string, QueryValue>;
  /** Sent as JSON when given */
  json?: unknown;
}

/** Plain fetch against the backend. Does not throw on HTTP errors. */
export function apiFetch(path: string, { query, json, ...init }: RequestOptions = {}): Promise<Response> {
  if (import.meta.env.VITE_SIMULATION_MODE === 'true') {
    let parsed = json;
    if (parsed === undefined && typeof init.body === 'string') {
      try {
        parsed = JSON.parse(init.body);
      } catch {
        parsed = undefined;
      }
    }
    return handleSimulatedApi(path, { method: init.method, query, json: parsed });
  }
  // The session cookie has to travel to the backend, which may be on another port
  if (json === undefined) return fetch(apiUrl(path, query), { credentials: 'include', ...init });
  return fetch(apiUrl(path, query), {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
    body: JSON.stringify(json)
  });
}

/** Fetches JSON and throws an ApiError carrying the server's reason on any HTTP error. */
export async function apiJson<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await apiFetch(path, options);
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) throw new ApiError(errorDetail(body, `Request failed (${res.status})`), res.status);
  return body as T;
}
