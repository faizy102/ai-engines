import { InferenceError, parseNdjson, type ProviderConfig } from '@xy/ai-core';
import { joinUrl, openStream, requestJson } from './http';

/**
 * Administrative Ollama operations (super admins only, platform providers only).
 * These change what is installed or resident in memory on the shared host.
 */

export interface OllamaRunningModel {
  name: string;
  size: number;
  size_vram: number;
  expires_at?: string;
  context_length?: number;
}

export interface OllamaPullProgress {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
}

/** Simple glob matching for allowlists such as "qwen3.5:*". */
export function matchesAllowlist(model: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const re = new RegExp(
      '^' +
        pattern
          .trim()
          .split('*')
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*') +
        '$',
      'i',
    );
    return re.test(model);
  });
}

export class OllamaAdmin {
  private readonly label = 'Ollama';

  constructor(private readonly config: ProviderConfig) {}

  private url(path: string) {
    return joinUrl(this.config.baseUrl, path);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { ...(this.config.headers ?? {}) };
    if (this.config.apiKey) h.authorization = `Bearer ${this.config.apiKey}`;
    return h;
  }

  async version(signal?: AbortSignal): Promise<string> {
    const res = await requestJson<{ version: string }>(this.config, this.label, 'GET', this.url('/api/version'), this.headers(), undefined, signal, 5_000);
    return res.version;
  }

  async running(signal?: AbortSignal): Promise<OllamaRunningModel[]> {
    const res = await requestJson<{ models?: OllamaRunningModel[] }>(this.config, this.label, 'GET', this.url('/api/ps'), this.headers(), undefined, signal, 5_000);
    return res.models ?? [];
  }

  /** Load a model into memory now so the first user request does not pay the load time. */
  async load(model: string, keepAlive: string, signal?: AbortSignal): Promise<void> {
    await requestJson(this.config, this.label, 'POST', this.url('/api/generate'), this.headers(), { model, keep_alive: keepAlive }, signal, 300_000);
  }

  async unload(model: string, signal?: AbortSignal): Promise<void> {
    await requestJson(this.config, this.label, 'POST', this.url('/api/generate'), this.headers(), { model, keep_alive: 0 }, signal, 60_000);
  }

  async remove(model: string, signal?: AbortSignal): Promise<void> {
    await requestJson(this.config, this.label, 'DELETE', this.url('/api/delete'), this.headers(), { model }, signal, 60_000);
  }

  /** Streams pull progress. The idle timeout (config.timeoutMs) resets on every progress line. */
  async *pull(model: string, signal?: AbortSignal): AsyncGenerator<OllamaPullProgress> {
    const stream = await openStream(
      { ...this.config, timeoutMs: Math.max(this.config.timeoutMs, 300_000) },
      this.label,
      this.url('/api/pull'),
      this.headers(),
      { model, stream: true },
      signal,
    );
    try {
      for await (const line of parseNdjson<OllamaPullProgress & { error?: string }>(stream.body, stream.touch)) {
        if (line.error) throw new InferenceError('PROVIDER_ERROR', `Ollama pull failed: ${line.error}`);
        yield line;
      }
    } catch (err) {
      throw stream.wrapError(err);
    } finally {
      stream.close();
    }
  }
}
