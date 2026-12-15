import {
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
import type { ModelCapability } from '@xy/shared';
import { joinUrl, openStream, requestJson } from './http';

/** Google Gemini (Generative Language API) adapter. */

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

function mapFinish(reason: string | undefined): FinishReason {
  if (!reason || reason === 'STOP') return 'stop';
  if (reason === 'MAX_TOKENS') return 'length';
  return 'other';
}

const stripPrefix = (name: string) => name.replace(/^models\//, '');

export class GeminiAdapter implements ProviderAdapter {
  readonly type = 'GEMINI' as const;
  private readonly label = 'Gemini';

  constructor(private readonly config: ProviderConfig) {}

  private url(path: string) {
    return joinUrl(this.config.baseUrl, path);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { ...(this.config.headers ?? {}) };
    if (this.config.apiKey) h['x-goog-api-key'] = this.config.apiKey;
    return h;
  }

  async *chatStream(request: ChatRequest): AsyncGenerator<ChatChunk> {
    const { params } = request;
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
    for (const m of request.messages) {
      if (m.role === 'system') continue;
      const role = m.role === 'assistant' ? 'model' : 'user';
      const last = contents.at(-1);
      if (last && last.role === role) last.parts.push({ text: m.content });
      else contents.push({ role, parts: [{ text: m.content }] });
    }
    const generationConfig: Record<string, unknown> = {};
    if (params.temperature !== undefined) generationConfig.temperature = params.temperature;
    if (params.topP !== undefined) generationConfig.topP = params.topP;
    if (params.maxOutputTokens) generationConfig.maxOutputTokens = params.maxOutputTokens;
    if (params.stop?.length) generationConfig.stopSequences = params.stop;
    if (params.reasoning) generationConfig.thinkingConfig = { includeThoughts: true };
    if (params.responseFormat) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseJsonSchema = params.responseFormat.schema;
    }

    const body: Record<string, unknown> = { contents, generationConfig };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    const url = this.url(`/models/${encodeURIComponent(stripPrefix(request.model))}:streamGenerateContent?alt=sse`);
    const stream = await openStream(this.config, this.label, url, this.headers(), body, request.signal);
    let usage: GeminiChunk['usageMetadata'];
    let finish: FinishReason = 'stop';
    try {
      for await (const frame of parseSse(stream.body, stream.touch)) {
        const chunk = JSON.parse(frame.data) as GeminiChunk;
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          if (!part.text) continue;
          yield part.thought ? { type: 'reasoning', content: part.text } : { type: 'delta', content: part.text };
        }
        if (candidate?.finishReason) finish = mapFinish(candidate.finishReason);
        if (chunk.usageMetadata) usage = chunk.usageMetadata;
      }
    } catch (err) {
      throw stream.wrapError(err);
    } finally {
      stream.close();
    }
    if (usage) {
      yield {
        type: 'usage',
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      };
    }
    yield { type: 'finish', reason: finish };
  }

  async embed(request: EmbeddingsRequest): Promise<EmbeddingsResult> {
    const model = stripPrefix(request.model);
    const res = await requestJson<{ embeddings: Array<{ values: number[] }> }>(
      this.config,
      this.label,
      'POST',
      this.url(`/models/${encodeURIComponent(model)}:batchEmbedContents`),
      this.headers(),
      {
        requests: request.input.map((text) => ({
          model: `models/${model}`,
          content: { parts: [{ text }] },
          ...(request.dimensions ? { outputDimensionality: request.dimensions } : {}),
        })),
      },
      request.signal,
    );
    return { vectors: res.embeddings.map((e) => e.values), inputTokens: null };
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const res = await requestJson<{
      models?: Array<{
        name: string;
        displayName?: string;
        inputTokenLimit?: number;
        outputTokenLimit?: number;
        supportedGenerationMethods?: string[];
      }>;
    }>(this.config, this.label, 'GET', this.url('/models?pageSize=1000'), this.headers(), undefined, signal, 20_000);
    return (res.models ?? []).map((m) => {
      const methods = m.supportedGenerationMethods ?? [];
      const caps: ModelCapability[] = [];
      if (methods.includes('generateContent')) caps.push('chat', 'streaming', 'tools', 'vision', 'structured_output');
      if (methods.includes('embedContent')) caps.push('embeddings');
      return {
        name: stripPrefix(m.name),
        displayName: m.displayName ?? stripPrefix(m.name),
        capabilities: caps,
        contextWindow: m.inputTokenLimit,
        maxOutputTokens: m.outputTokenLimit,
      };
    });
  }

  async testConnection(signal?: AbortSignal): Promise<ConnectionTestResult> {
    const start = Date.now();
    const models = await this.listModels(signal);
    return { ok: true, latencyMs: Date.now() - start, message: `Gemini is reachable (${models.length} models)`, version: null };
  }
}
