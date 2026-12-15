import { InferenceError, isAbortError } from '@xy/ai-core';

/**
 * Client for the internal xy-translate service (services/translate). The service has no
 * public port; an optional shared token adds defence in depth on the internal network.
 */

export interface MtServiceConfig {
  baseUrl: string;
  token?: string | null;
  /** Default request timeout. Translation calls use their own, longer one. */
  timeoutMs?: number;
}

export interface ServicePair {
  source: string;
  target: string;
}

export interface ServiceModel {
  id: string;
  repo: string;
  revision: string | null;
  family: string;
  name: string;
  license: string | null;
  commercial_use: boolean | null;
  quantization: string | null;
  languages: string[];
  pairs: ServicePair[] | null;
  size_bytes: number | null;
  installed_at: string | null;
  status: 'installed' | 'installing' | 'failed';
  progress: { phase: string; completed: number | null; total: number | null } | null;
  error: string | null;
  loaded: boolean;
  last_used_at: string | null;
}

export interface ServiceCatalogEntry {
  repo: string;
  family: string;
  name: string;
  description: string;
  license: string | null;
  commercial_use: boolean | null;
  approx_download_mb: number | null;
  languages: number | string[] | null;
}

export interface ServiceTranslation {
  text: string;
  alternatives: string[];
  score: number | null;
  truncated: boolean;
}

export interface ServiceTranslateResponse {
  model: string;
  revision: string | null;
  family: string;
  translations: ServiceTranslation[];
  usage: { input_tokens: number; output_tokens: number };
  timings: { load_ms: number; translate_ms: number };
}

export interface ServiceMetrics {
  process?: { cpu_percent?: number; rss_bytes?: number; threads?: number };
  cgroup?: { memory_limit_bytes?: number | null; memory_usage_bytes?: number | null } | null;
  loaded_models?: Array<{ id: string; loaded_at?: string; last_used_at?: string }>;
  counters?: { requests?: number; segments?: number; characters?: number; errors?: number; translate_ms_total?: number };
}

const LABEL = 'Translation service';

export class MtServiceClient {
  private readonly base: string;

  constructor(private readonly config: MtServiceConfig) {
    this.base = config.baseUrl.replace(/\/+$/, '');
  }

  private async call<T>(method: string, path: string, body?: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs ?? this.config.timeoutMs ?? 15_000);
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.config.token) headers.authorization = `Bearer ${this.config.token}`;
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (signal?.aborted) throw new InferenceError('CANCELLED', 'Request cancelled', { cause: err });
      if (isAbortError(err)) {
        throw new InferenceError('PROVIDER_TIMEOUT', `${LABEL} did not respond in time`, { retryable: true, providerFault: true, cause: err });
      }
      throw new InferenceError('TRANSLATION_SERVICE_UNAVAILABLE', `${LABEL} is unreachable`, { retryable: true, providerFault: true, cause: err });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const detail = (json as { error?: { code?: string; message?: string } } | null)?.error;
      const message = `${LABEL}: ${detail?.message ?? (text.slice(0, 300) || res.statusText)}`;
      const code = detail?.code;
      if (res.status === 404) throw new InferenceError('MODEL_UNAVAILABLE', message, { status: 404, retryable: true });
      if (code === 'UNSUPPORTED_PAIR' || code === 'UNSUPPORTED_LANGUAGE') {
        throw new InferenceError('UNSUPPORTED_LANGUAGE_PAIR', message, { status: res.status, retryable: true });
      }
      if (res.status === 401 || res.status === 403) {
        throw new InferenceError(code === 'LICENSE_NOT_ALLOWED' ? 'FORBIDDEN' : 'TRANSLATION_SERVICE_UNAVAILABLE', message, { status: res.status });
      }
      if (res.status === 409) throw new InferenceError('CONFLICT', message, { status: 409 });
      if (res.status === 413) throw new InferenceError('PAYLOAD_TOO_LARGE', message, { status: 413 });
      if (res.status === 400 || res.status === 422) throw new InferenceError('BAD_REQUEST', message, { status: res.status });
      throw new InferenceError('PROVIDER_ERROR', message, { status: res.status, retryable: res.status >= 500, providerFault: res.status >= 500 });
    }
    return json as T;
  }

  health(signal?: AbortSignal) {
    return this.call<{ status: string; version?: string }>('GET', '/health', undefined, 5_000, signal);
  }

  catalog() {
    return this.call<{ data: ServiceCatalogEntry[] }>('GET', '/v1/catalog').then((r) => r.data);
  }

  models() {
    return this.call<{ data: ServiceModel[] }>('GET', '/v1/models').then((r) => r.data);
  }

  model(id: string) {
    return this.call<ServiceModel>('GET', `/v1/models/${encodeURIComponent(id)}`);
  }

  install(repo: string, revision?: string, force = false) {
    return this.call<{ id: string; status: string }>('POST', '/v1/models/install', { repo, revision, force }, 30_000);
  }

  remove(id: string) {
    return this.call<{ ok: boolean }>('DELETE', `/v1/models/${encodeURIComponent(id)}`, undefined, 60_000);
  }

  load(id: string) {
    return this.call<{ ok: boolean; load_ms?: number }>('POST', `/v1/models/${encodeURIComponent(id)}/load`, {}, 180_000);
  }

  unload(id: string) {
    return this.call<{ ok: boolean }>('POST', `/v1/models/${encodeURIComponent(id)}/unload`, {}, 30_000);
  }

  translate(
    body: { model: string; source_lang: string; target_lang: string; segments: string[]; beam_size?: number; num_hypotheses?: number },
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ) {
    return this.call<ServiceTranslateResponse>('POST', '/v1/translate', body, timeoutMs, signal);
  }

  detect(texts: string[], signal?: AbortSignal) {
    return this.call<{ results: Array<{ language: string | null; confidence: number }> }>('POST', '/v1/detect', { texts }, 30_000, signal).then(
      (r) => r.results,
    );
  }

  metrics() {
    return this.call<ServiceMetrics>('GET', '/v1/metrics', undefined, 5_000);
  }
}
