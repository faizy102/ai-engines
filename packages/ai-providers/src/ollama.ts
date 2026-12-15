import {
  InferenceError,
  parseNdjson,
  type ChatChunk,
  type ChatRequest,
  type ConnectionTestResult,
  type DiscoveredModel,
  type EmbeddingsRequest,
  type EmbeddingsResult,
  type FinishReason,
  type ProviderAdapter,
  type ProviderConfig,
} from '@xy/ai-core';
import type { ModelCapability } from '@xy/shared';
import { joinUrl, openStream, requestJson } from './http';

/**
 * Native Ollama API adapter. The native API (rather than Ollama's OpenAI shim) exposes what a
 * CPU deployment needs: keep_alive, num_ctx, thinking control and precise timing metrics.
 */

interface OllamaChatChunk {
  message?: { role: string; content?: string; thinking?: string };
  done: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
  error?: string;
}

interface OllamaTagsResponse {
  models: Array<{
    name: string;
    model: string;
    size: number;
    modified_at?: string;
    details?: { family?: string; parameter_size?: string; quantization_level?: string; format?: string };
  }>;
}

export interface OllamaShowResponse {
  capabilities?: string[];
  details?: Record<string, unknown>;
  model_info?: Record<string, unknown>;
}

const CAPABILITY_MAP: Record<string, ModelCapability[]> = {
  completion: ['chat', 'streaming', 'structured_output'],
  tools: ['tools'],
  thinking: ['reasoning'],
  vision: ['vision'],
  embedding: ['embeddings'],
};

export function mapOllamaCapabilities(raw: string[] | undefined): ModelCapability[] {
  const out = new Set<ModelCapability>();
  for (const cap of raw ?? ['completion']) for (const m of CAPABILITY_MAP[cap] ?? []) out.add(m);
  return [...out];
}

export function nativeContextLength(show: OllamaShowResponse): number | undefined {
  for (const [key, value] of Object.entries(show.model_info ?? {})) {
    if (key.endsWith('.context_length') && typeof value === 'number') return value;
  }
  return undefined;
}

function mapFinish(reason: string | undefined): FinishReason {
  if (!reason || reason === 'stop') return 'stop';
  if (reason === 'length') return 'length';
  return 'other';
}

export class OllamaAdapter implements ProviderAdapter {
  readonly type = 'OLLAMA' as const;
  private readonly label: string;

  constructor(private readonly config: ProviderConfig) {
    this.label = 'Ollama';
  }

  private url(path: string) {
    return joinUrl(this.config.baseUrl, path);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { ...(this.config.headers ?? {}) };
    if (this.config.apiKey) h.authorization = `Bearer ${this.config.apiKey}`;
    return h;
  }

  async *chatStream(request: ChatRequest): AsyncGenerator<ChatChunk> {
    const { params } = request;
    const options: Record<string, unknown> = {};
    if (params.contextWindow) options.num_ctx = params.contextWindow;
    if (params.maxOutputTokens) options.num_predict = params.maxOutputTokens;
    if (params.temperature !== undefined) options.temperature = params.temperature;
    if (params.topP !== undefined) options.top_p = params.topP;
    if (params.stop?.length) options.stop = params.stop;

    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
      options,
    };
    if (params.keepAlive) body.keep_alive = params.keepAlive;
    if (params.reasoning !== undefined) body.think = params.reasoning;
    if (params.responseFormat) body.format = params.responseFormat.schema;

    const stream = await openStream(this.config, this.label, this.url('/api/chat'), this.headers(), body, request.signal);
    try {
      for await (const chunk of parseNdjson<OllamaChatChunk>(stream.body, stream.touch)) {
        if (chunk.error) {
          throw new InferenceError('PROVIDER_ERROR', `Ollama: ${chunk.error}`, { retryable: false });
        }
        if (chunk.message?.thinking) yield { type: 'reasoning', content: chunk.message.thinking };
        if (chunk.message?.content) yield { type: 'delta', content: chunk.message.content };
        if (chunk.done) {
          yield {
            type: 'usage',
            inputTokens: chunk.prompt_eval_count ?? 0,
            outputTokens: chunk.eval_count ?? 0,
            generationMs: chunk.eval_duration ? Math.round(chunk.eval_duration / 1e6) : undefined,
          };
          yield { type: 'finish', reason: mapFinish(chunk.done_reason) };
        }
      }
    } catch (err) {
      throw stream.wrapError(err);
    } finally {
      stream.close();
    }
  }

  async embed(request: EmbeddingsRequest): Promise<EmbeddingsResult> {
    const body: Record<string, unknown> = { model: request.model, input: request.input, truncate: true };
    if (request.dimensions) body.dimensions = request.dimensions;
    const res = await requestJson<{ embeddings: number[][]; prompt_eval_count?: number }>(
      this.config,
      this.label,
      'POST',
      this.url('/api/embed'),
      this.headers(),
      body,
      request.signal,
    );
    return { vectors: res.embeddings, inputTokens: res.prompt_eval_count ?? null };
  }

  async show(model: string, signal?: AbortSignal): Promise<OllamaShowResponse> {
    return requestJson<OllamaShowResponse>(this.config, this.label, 'POST', this.url('/api/show'), this.headers(), { model }, signal, 15_000);
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const tags = await requestJson<OllamaTagsResponse>(
      this.config,
      this.label,
      'GET',
      this.url('/api/tags'),
      this.headers(),
      undefined,
      signal,
      15_000,
    );
    const out: DiscoveredModel[] = [];
    // Sequential on purpose: /api/show is cheap, and this avoids bursts on a busy CPU host.
    for (const m of tags.models ?? []) {
      let show: OllamaShowResponse = {};
      try {
        show = await this.show(m.name, signal);
      } catch {
        /* keep defaults */
      }
      out.push({
        name: m.name,
        displayName: m.name,
        capabilities: mapOllamaCapabilities(show.capabilities),
        sizeBytes: m.size,
        details: {
          family: m.details?.family ?? null,
          parameterSize: m.details?.parameter_size ?? null,
          quantization: m.details?.quantization_level ?? null,
          nativeContextLength: nativeContextLength(show) ?? null,
        },
      });
    }
    return out;
  }

  async testConnection(signal?: AbortSignal): Promise<ConnectionTestResult> {
    const start = Date.now();
    const res = await requestJson<{ version: string }>(
      this.config,
      this.label,
      'GET',
      this.url('/api/version'),
      this.headers(),
      undefined,
      signal,
      10_000,
    );
    return { ok: true, latencyMs: Date.now() - start, message: `Ollama ${res.version} is reachable`, version: res.version };
  }
}
