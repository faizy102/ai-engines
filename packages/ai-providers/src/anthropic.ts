import {
  InferenceError,
  parseSse,
  type ChatChunk,
  type ChatMessage,
  type ChatRequest,
  type ConnectionTestResult,
  type DiscoveredModel,
  type FinishReason,
  type ProviderAdapter,
  type ProviderConfig,
} from '@xy/ai-core';
import { joinUrl, openStream, requestJson } from './http';

/** Anthropic Messages API adapter (no embeddings endpoint exists, so `embed` is omitted). */

const API_VERSION = '2023-06-01';

interface AnthropicEvent {
  type: string;
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string };
  usage?: { output_tokens?: number; input_tokens?: number };
  error?: { type?: string; message?: string };
}

function mapFinish(reason: string | undefined): FinishReason {
  if (!reason || reason === 'end_turn' || reason === 'stop_sequence') return 'stop';
  if (reason === 'max_tokens') return 'length';
  return 'other';
}

/** Anthropic requires alternating user/assistant turns; merge consecutive same-role turns. */
export function toAnthropicMessages(messages: readonly ChatMessage[]) {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const last = turns.at(-1);
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  if (turns[0]?.role === 'assistant') turns.unshift({ role: 'user', content: '(continued)' });
  return { system: system || undefined, messages: turns };
}

export class AnthropicAdapter implements ProviderAdapter {
  readonly type = 'ANTHROPIC' as const;
  private readonly label = 'Anthropic';

  constructor(private readonly config: ProviderConfig) {}

  private url(path: string) {
    return joinUrl(this.config.baseUrl, path);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'anthropic-version': API_VERSION, ...(this.config.headers ?? {}) };
    if (this.config.apiKey) h['x-api-key'] = this.config.apiKey;
    return h;
  }

  async *chatStream(request: ChatRequest): AsyncGenerator<ChatChunk> {
    const { params } = request;
    const { system, messages } = toAnthropicMessages(request.messages);
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: params.maxOutputTokens ?? 1024,
      messages,
      stream: true,
    };
    if (system) body.system = system;
    if (params.temperature !== undefined) body.temperature = Math.min(1, params.temperature);
    if (params.stop?.length) body.stop_sequences = params.stop;

    const stream = await openStream(this.config, this.label, this.url('/v1/messages'), this.headers(), body, request.signal);
    let inputTokens = 0;
    let outputTokens = 0;
    let finish: FinishReason = 'stop';
    try {
      for await (const frame of parseSse(stream.body, stream.touch)) {
        const event = JSON.parse(frame.data) as AnthropicEvent;
        switch (event.type) {
          case 'message_start':
            inputTokens = event.message?.usage?.input_tokens ?? 0;
            outputTokens = event.message?.usage?.output_tokens ?? 0;
            break;
          case 'content_block_delta':
            if (event.delta?.type === 'text_delta' && event.delta.text) yield { type: 'delta', content: event.delta.text };
            else if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
              yield { type: 'reasoning', content: event.delta.thinking };
            }
            break;
          case 'message_delta':
            if (event.usage?.output_tokens !== undefined) outputTokens = event.usage.output_tokens;
            if (event.delta?.stop_reason) finish = mapFinish(event.delta.stop_reason);
            break;
          case 'error': {
            const overloaded = event.error?.type === 'overloaded_error';
            throw new InferenceError('PROVIDER_ERROR', `Anthropic: ${event.error?.message ?? 'stream error'}`, {
              retryable: overloaded,
              providerFault: overloaded,
            });
          }
          default:
            break;
        }
      }
    } catch (err) {
      throw stream.wrapError(err);
    } finally {
      stream.close();
    }
    yield { type: 'usage', inputTokens, outputTokens };
    yield { type: 'finish', reason: finish };
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const res = await requestJson<{ data?: Array<{ id: string; display_name?: string }> }>(
      this.config,
      this.label,
      'GET',
      this.url('/v1/models?limit=1000'),
      this.headers(),
      undefined,
      signal,
      20_000,
    );
    return (res.data ?? []).map((m) => ({
      name: m.id,
      displayName: m.display_name ?? m.id,
      capabilities: ['chat', 'streaming', 'tools', 'vision', 'structured_output'],
    }));
  }

  async testConnection(signal?: AbortSignal): Promise<ConnectionTestResult> {
    const start = Date.now();
    const models = await this.listModels(signal);
    return { ok: true, latencyMs: Date.now() - start, message: `Anthropic is reachable (${models.length} models)`, version: null };
  }
}
