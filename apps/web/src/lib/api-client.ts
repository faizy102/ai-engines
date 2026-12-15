import { isApiErrorBody, type ErrorCode, type SessionResponse } from '@xy/shared';
import { API_URL } from './env';
import { useSession } from './session-store';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'NETWORK_ERROR' | 'UNKNOWN';
  readonly details: unknown;
  readonly requestId: string | undefined;

  constructor(
    status: number,
    code: ApiError['code'],
    message: string,
    details?: unknown,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}

/** Turns a non-2xx response into an ApiError, reading the standard error envelope when present. */
export async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (isApiErrorBody(body)) {
    return new ApiError(res.status, body.error.code, body.error.message, body.error.details, body.error.requestId);
  }
  return new ApiError(res.status, 'UNKNOWN', res.statusText || `Request failed (${res.status})`);
}

export const CSRF_HEADER = { 'X-Requested-With': 'xy-web' } as const;

type AuthFailureHandler = () => void;
let onAuthFailure: AuthFailureHandler = () => {
  if (typeof window === 'undefined') return;
  const next = window.location.pathname + window.location.search;
  if (!window.location.pathname.startsWith('/login')) {
    window.location.assign(`/login?next=${encodeURIComponent(next)}`);
  }
};

/** Lets the app shell route with the Next router instead of a hard navigation. */
export function setAuthFailureHandler(handler: AuthFailureHandler) {
  onAuthFailure = handler;
}

let refreshInFlight: Promise<SessionResponse | null> | null = null;

/**
 * Exchanges the httpOnly refresh cookie for a new access token. Single-flight: concurrent
 * callers share one request, which matters because refresh tokens rotate on every use.
 */
export function refreshSession(fetchImpl: typeof fetch = fetch): Promise<SessionResponse | null> {
  refreshInFlight ??= (async () => {
    try {
      const res = await fetchImpl(`${API_URL}/v1/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { ...CSRF_HEADER },
      });
      if (!res.ok) return null;
      const session = (await res.json()) as SessionResponse;
      useSession.getState().setSession(session);
      return session;
    } catch {
      return null;
    } finally {
      queueMicrotask(() => {
        refreshInFlight = null;
      });
    }
  })();
  return refreshInFlight;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Send the access token (default true). */
  auth?: boolean;
  /** Send X-Organization-Id (default true). */
  org?: boolean;
  /** Override fetch (tests). */
  fetchImpl?: typeof fetch;
}

export function buildUrl(path: string, query?: RequestOptions['query']): string {
  let url = `${API_URL}${path}`;
  if (query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      params.set(k, String(v));
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

/**
 * Low-level fetch with auth headers and one transparent refresh-and-retry on 401.
 * Returns the raw Response (used directly for SSE streams).
 */
export async function authorizedFetch(path: string, options: RequestOptions = {}): Promise<Response> {
  const { method = 'GET', body, query, headers, signal, auth = true, org = true, fetchImpl = fetch } = options;

  const send = () => {
    const state = useSession.getState();
    const h: Record<string, string> = { Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth && state.accessToken) h.Authorization = `Bearer ${state.accessToken}`;
    if (org && state.activeOrganizationId) h['X-Organization-Id'] = state.activeOrganizationId;
    return fetchImpl(buildUrl(path, query), {
      method,
      headers: h,
      credentials: 'include',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  };

  let res: Response;
  try {
    res = await send();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the XY AI API. Check your connection.');
  }

  if (res.status === 401 && auth) {
    const refreshed = await refreshSession(fetchImpl);
    if (!refreshed) {
      useSession.getState().clear();
      onAuthFailure();
      return res;
    }
    try {
      res = await send();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the XY AI API. Check your connection.');
    }
  }
  return res;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await authorizedFetch(path, options);
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) => apiRequest<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'POST', body: body ?? {} }),
  patch: <T>(path: string, body: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PATCH', body }),
  put: <T>(path: string, body: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PUT', body }),
  delete: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'DELETE', ...(body === undefined ? {} : { body }) }),
};
