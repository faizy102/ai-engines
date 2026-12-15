import {
  InferenceError,
  parseSse,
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
import { PROVIDER_PRESETS, type ModelCapability, type ProviderType } from '@xy/shared';
import { joinUrl, openStream, requestJson } from './http';

/**
 * One adapter for every OpenAI-compatible API: OpenAI, DeepSeek, OpenRouter, vLLM and custom
 * endpoints. Vendor differences are small and handled by flags below.
 */

interface ChatCompletionChunk {
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
}

interface ModelsResponse {
  data?: Array<{ id: string; context_length?: number; max_model_len?: number; name?: string }>;
}

function mapFinish(reason: string | null | undefined): FinishReason {
  if (!reason || reason === 'stop') return 'stop';
  if (reason === 'length') return 'length';
  return 'other';
}

function guessCapabilities(id: string): ModelCapability[] {
  if (/embed/i.test(id)) return ['embeddings'];
  return ['chat', 'streaming'];
}

export class OpenAiCompatibleAdapter implements ProviderAdapter {
  readonly type: ProviderType;
  private readonly label: string;

  constructor(private readonly config: ProviderConfig) {
    this.type = config.type;
    this.label = PROVIDER_PRESETS[config.type].label;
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
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
    };
    if (this.type !== 'OPENAI_COMPATIBLE') body.stream_options = { include_usage: true };
    if (params.temperature !== undefined) body.temperature = params.temperature;
    if (params.topP !== undefined) body.top_p = params.topP;
    if (params.stop?.length) body.stop = params.stop;
    if (params.maxOutputTokens) {
      // OpenAI's newer models reject max_tokens; everyone else still expects it.
      body[this.type === 'OPENAI' ? 'max_completion_tokens' : 'max_tokens'] = params.maxOutputTokens;
    }
    if (params.responseFormat) {
      if (this.type === 'OPENAI' || this.type === 'OPENROUTER' || this.type === 'VLLM') {
        body.response_format = {
          type: 'json_schema',
          json_schema: { name: params.responseFormat.name, schema: params.responseFormat.schema, strict: false },
        };
      } else if (this.type === 'DEEPSEEK') {
        body.response_format = { type: 'json_object' };
      }
    }
    if (params.reasoning !== undefined) {
      if (this.type === 'VLLM') body.chat_template_kwargs = { enable_thinking: params.reasoning };
      if (this.type === 'OPENROUTER') body.reasoning = { enabled: params.reasoning };
    }

    const stream = await openStream(this.config, this.label, this.url('/chat/completions'), this.headers(), body, request.signal);
    let finish: FinishReason | null = null;
    let usage: { inputTokens: number; outputTokens: number } | null = null;
    try {
      for await (const frame of parseSse(stream.body, stream.touch)) {
        if (frame.data === '[DONE]') break;
        const chunk = JSON.parse(frame.data) as ChatCompletionChunk;
        if (chunk.error) {
          throw new InferenceError('PROVIDER_ERROR', `${this.label}: ${chunk.error.message ?? 'stream error'}`, {
            retryable: false,
          });
        }
        const choice = chunk.choices?.[0];
        const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
        if (reasoning) yield { type: 'reasoning', content: reasoning };
        if (choice?.delta?.content) yield { type: 'delta', content: choice.delta.content };
        if (choice?.finish_reason) finish = mapFinish(choice.finish_reason);
        if (chunk.usage) {
          usage = { inputTokens: chunk.usage.prompt_tokens ?? 0, outputTokens: chunk.usage.completion_tokens ?? 0 };
        }
      }
    } catch (err) {
      throw stream.wrapError(err);
    } finally {
      stream.close();
    }
    if (usage) yield { type: 'usage', ...usage };
    yield { type: 'finish', reason: finish ?? 'stop' };
  }

  async embed(request: EmbeddingsRequest): Promise<EmbeddingsResult> {
    const body: Record<string, unknown> = { model: request.model, input: request.input };
    if (request.dimensions) body.dimensions = request.dimensions;
    const res = await requestJson<{ data: Array<{ embedding: number[]; index: number }>; usage?: { prompt_tokens?: number } }>(
      this.config,
      this.label,
      'POST',
      this.url('/embeddings'),
      this.headers(),
      body,
      request.signal,
    );
    const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    return { vectors, inputTokens: res.usage?.prompt_tokens ?? null };
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const res = await requestJson<ModelsResponse>(this.config, this.label, 'GET', this.url('/models'), this.headers(), undefined, signal, 20_000);
    return (res.data ?? []).map((m) => ({
      name: m.id,
      displayName: m.name ?? m.id,
      capabilities: guessCapabilities(m.id),
      contextWindow: m.context_length ?? m.max_model_len,
    }));
  }

  async testConnection(signal?: AbortSignal): Promise<ConnectionTestResult> {
    const start = Date.now();
    const models = await this.listModels(signal);
    return {
      ok: true,
      latencyMs: Date.now() - start,
      message: `${this.label} is reachable (${models.length} models)`,
      version: null,
    };
  }
}
