import {
  errorDetail,
  errorFromStatus,
  InferenceError,
  providerFetch,
  readJsonCapped,
  readTextCapped,
  toNetworkError,
  type ProviderConfig,
} from '@xy/ai-core';

export interface OpenedStream {
  body: AsyncIterable<Uint8Array>;
  /** Reset the idle timer; pass to the frame parser so every chunk counts as activity. */
  touch: () => void;
  close: () => void;
  /** Convert an error thrown while reading the body into a platform error. */
  wrapError: (err: unknown) => InferenceError;
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + (path.startsWith('/') ? path : `/${path}`);
}

/** POST a streaming request and return the body once the status is known to be OK. */
export async function openStream(
  config: ProviderConfig,
  label: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
): Promise<OpenedStream> {
  const res = await providerFetch(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream, application/x-ndjson, application/json', ...headers },
      body: JSON.stringify(body),
    },
    { allowPrivateNetwork: config.allowPrivateNetwork, timeoutMs: config.timeoutMs, signal, providerLabel: label },
  );
  if (!res.response.ok) {
    const text = await readTextCapped(res.response).catch(() => '');
    res.done();
    throw errorFromStatus(res.response.status, errorDetail(text), label);
  }
  if (!res.response.body) {
    res.done();
    throw new InferenceError('PROVIDER_ERROR', `${label} returned an empty stream`, { retryable: true });
  }
  return {
    body: res.response.body as AsyncIterable<Uint8Array>,
    touch: res.touch,
    close: res.done,
    wrapError: (err: unknown) => {
      const timedOut = (res.signal.reason as { name?: string } | undefined)?.name === 'TimeoutError';
      if (err instanceof InferenceError) return err;
      if (err instanceof SyntaxError) {
        return new InferenceError('PROVIDER_ERROR', `${label} sent a malformed stream`, { retryable: true, cause: err });
      }
      return toNetworkError(err, label, timedOut, signal);
    },
  };
}

/** Non-streaming JSON request with status mapping and a body size cap. */
export async function requestJson<T>(
  config: ProviderConfig,
  label: string,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  headers: Record<string, string>,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<T> {
  const res = await providerFetch(
    url,
    {
      method,
      headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    },
    {
      allowPrivateNetwork: config.allowPrivateNetwork,
      timeoutMs: timeoutMs ?? config.timeoutMs,
      signal,
      providerLabel: label,
    },
  );
  try {
    if (!res.response.ok) {
      const text = await readTextCapped(res.response).catch(() => '');
      throw errorFromStatus(res.response.status, errorDetail(text), label);
    }
    if (res.response.status === 204) return undefined as T;
    const text = await readTextCapped(res.response, 16 * 1024 * 1024);
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw new InferenceError('PROVIDER_ERROR', `${label} returned invalid JSON`, { cause: err });
    }
  } catch (err) {
    if (err instanceof InferenceError) throw err;
    const timedOut = (res.signal.reason as { name?: string } | undefined)?.name === 'TimeoutError';
    throw toNetworkError(err, label, timedOut, signal);
  } finally {
    res.done();
  }
}

export { readJsonCapped };
