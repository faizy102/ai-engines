import type { ProviderType } from '@xy/shared';
import { estimateTokens, trimToContextWindow } from './context';
import { InferenceError, isAbortError } from './errors';
import type { ProviderHealthTracker } from './health';
import type { InferenceScheduler, PoolSpec } from './scheduler';
import type { ChatMessage, EmbeddingsResult, FinishReason, ProviderAdapter, ResponseFormat } from './types';

/** A concrete model on a concrete provider, ready to call. Built by the API's model router. */
export interface InferenceTarget {
  modelId: string;
  /** Provider-native model identifier. */
  modelName: string;
  alias: string;
  displayName: string;
  providerId: string;
  providerName: string;
  providerType: ProviderType;
  isSelfHosted: boolean;
  pool: PoolSpec;
  adapter: ProviderAdapter;
  contextWindow: number;
  maxOutputTokens: number;
  reasoningCapable: boolean;
  defaults: { temperature?: number; reasoning?: boolean; keepAlive?: string };
  pricing: { inputPer1M: number | null; outputPer1M: number | null };
}

export type GatewayEvent =
  | { type: 'queued'; position: number }
  | { type: 'started'; target: InferenceTarget; queueWaitMs: number }
  | { type: 'fallback'; from: InferenceTarget; to: InferenceTarget; reason: string }
  | { type: 'delta'; content: string }
  | { type: 'reasoning'; content: string };

export interface GenerationParams {
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  stop?: string[];
  /** Overrides the model's thinking default (only sent to reasoning-capable models). */
  reasoning?: boolean;
  responseFormat?: ResponseFormat;
}

export interface GenerateInput {
  /** Primary target first, then fallbacks in order. */
  targets: InferenceTarget[];
  messages: ChatMessage[];
  params?: GenerationParams;
  priority: number;
  signal?: AbortSignal;
  onEvent?: (event: GatewayEvent) => void;
}

export interface GenerationResult {
  target: InferenceTarget;
  content: string;
  reasoning: string;
  inputTokens: number;
  outputTokens: number;
  /** False when token counts are estimates (provider reported none). */
  usageReported: boolean;
  finishReason: FinishReason;
  cancelled: boolean;
  queueWaitMs: number;
  ttftMs: number | null;
  durationMs: number;
  tokensPerSecond: number | null;
  estimatedCostUsd: number;
  droppedMessages: number;
}

/** Thrown when every candidate failed. Carries what is known for usage accounting. */
export class GenerationFailure extends Error {
  constructor(
    readonly error: InferenceError,
    readonly target: InferenceTarget | null,
    readonly queueWaitMs: number,
    readonly durationMs: number,
    readonly partialContent: string,
  ) {
    super(error.message, { cause: error });
    this.name = 'GenerationFailure';
  }
}

export interface GatewayLimits {
  maxQueueSize: number;
  maxQueueWaitMs: number;
}

export function costUsd(inputTokens: number, outputTokens: number, pricing: InferenceTarget['pricing']): number {
  const cost = (inputTokens * (pricing.inputPer1M ?? 0) + outputTokens * (pricing.outputPer1M ?? 0)) / 1_000_000;
  return Math.round(cost * 1e6) / 1e6;
}

function normalizeError(err: unknown, signal?: AbortSignal): InferenceError {
  if (err instanceof InferenceError) return err;
  if (signal?.aborted || isAbortError(err)) return new InferenceError('CANCELLED', 'Request cancelled', { cause: err });
  return new InferenceError('PROVIDER_ERROR', (err as Error)?.message ?? 'Unknown provider error', {
    retryable: true,
    providerFault: true,
    cause: err,
  });
}

export class InferenceGateway {
  constructor(
    private readonly scheduler: InferenceScheduler,
    private readonly health: ProviderHealthTracker,
    private readonly limits: GatewayLimits,
  ) {}

  async generate(input: GenerateInput): Promise<GenerationResult> {
    const { targets, signal } = input;
    if (targets.length === 0) throw new InferenceError('MODEL_UNAVAILABLE', 'No model is available for this request');
    const emit = input.onEvent ?? (() => undefined);
    const started = Date.now();
    let lastError: InferenceError | null = null;
    let lastTarget: InferenceTarget | null = null;
    let totalQueueWait = 0;

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]!;
      const isLast = i === targets.length - 1;
      if (lastTarget && lastError) {
        emit({ type: 'fallback', from: lastTarget, to: target, reason: lastError.message });
      }
      lastTarget = target;

      if (!isLast && (await this.health.isTripped(target.providerId))) {
        lastError = new InferenceError('MODEL_UNAVAILABLE', `${target.providerName} is temporarily unavailable`, {
          retryable: true,
        });
        continue;
      }

      const maxOut = Math.min(input.params?.maxOutputTokens ?? target.maxOutputTokens, target.maxOutputTokens);
      const trimmed = trimToContextWindow(input.messages, {
        contextWindow: target.contextWindow,
        reserveOutputTokens: maxOut,
      });

      const lease = await this.scheduler.acquire({
        pool: target.pool,
        priority: input.priority,
        maxQueueSize: this.limits.maxQueueSize,
        maxWaitMs: this.limits.maxQueueWaitMs,
        signal,
        onPosition: (position) => emit({ type: 'queued', position }),
      });
      totalQueueWait += lease.waitedMs;
      emit({ type: 'started', target, queueWaitMs: lease.waitedMs });

      const genStart = Date.now();
      let content = '';
      let reasoning = '';
      let ttftMs: number | null = null;
      let usage: { inputTokens: number; outputTokens: number; generationMs?: number } | null = null;
      let finishReason: FinishReason = 'stop';

      try {
        const stream = target.adapter.chatStream({
          model: target.modelName,
          messages: trimmed.messages,
          signal,
          params: {
            temperature: input.params?.temperature ?? target.defaults.temperature,
            topP: input.params?.topP,
            stop: input.params?.stop,
            maxOutputTokens: maxOut,
            contextWindow: target.contextWindow,
            reasoning: target.reasoningCapable ? (input.params?.reasoning ?? target.defaults.reasoning ?? false) : undefined,
            keepAlive: target.defaults.keepAlive,
            responseFormat: input.params?.responseFormat,
          },
        });
        for await (const chunk of stream) {
          if (chunk.type === 'delta' || chunk.type === 'reasoning') {
            ttftMs ??= Date.now() - genStart;
            if (chunk.type === 'delta') content += chunk.content;
            else reasoning += chunk.content;
            emit(chunk.type === 'delta' ? { type: 'delta', content: chunk.content } : { type: 'reasoning', content: chunk.content });
          } else if (chunk.type === 'usage') {
            usage = chunk;
          } else if (chunk.type === 'finish') {
            finishReason = chunk.reason;
          }
          // Do not rely on adapters noticing the abort: stop pulling as soon as it fires.
          if (signal?.aborted) throw new InferenceError('CANCELLED', 'Request cancelled');
        }
        await this.health.reportSuccess(target.providerId).catch(() => undefined);
        return this.buildResult(target, trimmed, content, reasoning, usage, finishReason, false, totalQueueWait, ttftMs, genStart);
      } catch (raw) {
        const err = normalizeError(raw, signal);
        if (err.code === 'CANCELLED') {
          return this.buildResult(target, trimmed, content, reasoning, usage, 'cancelled', true, totalQueueWait, ttftMs, genStart);
        }
        if (err.providerFault) await this.health.reportFailure(target.providerId).catch(() => undefined);
        const producedOutput = content.length > 0 || reasoning.length > 0;
        if (!producedOutput && err.retryable && !isLast) {
          lastError = err;
          continue;
        }
        throw new GenerationFailure(err, target, totalQueueWait, Date.now() - started, content);
      } finally {
        await lease.release();
      }
    }

    throw new GenerationFailure(
      lastError ?? new InferenceError('MODEL_UNAVAILABLE', 'No model is available'),
      lastTarget,
      totalQueueWait,
      Date.now() - started,
      '',
    );
  }

  private buildResult(
    target: InferenceTarget,
    trimmed: { estimatedInputTokens: number; droppedCount: number },
    content: string,
    reasoning: string,
    usage: { inputTokens: number; outputTokens: number; generationMs?: number } | null,
    finishReason: FinishReason,
    cancelled: boolean,
    queueWaitMs: number,
    ttftMs: number | null,
    genStart: number,
  ): GenerationResult {
    const durationMs = Date.now() - genStart;
    const inputTokens = usage?.inputTokens ?? trimmed.estimatedInputTokens;
    const outputTokens = usage?.outputTokens ?? estimateTokens(content) + estimateTokens(reasoning);
    const genMs = usage?.generationMs ?? (ttftMs !== null ? durationMs - ttftMs : null);
    const tokensPerSecond =
      genMs && genMs > 0 && outputTokens > 1 ? Math.round((outputTokens / (genMs / 1000)) * 100) / 100 : null;
    return {
      target,
      content,
      reasoning,
      inputTokens,
      outputTokens,
      usageReported: usage !== null,
      finishReason,
      cancelled,
      queueWaitMs,
      ttftMs,
      durationMs,
      tokensPerSecond,
      estimatedCostUsd: costUsd(inputTokens, outputTokens, target.pricing),
      droppedMessages: trimmed.droppedCount,
    };
  }

  /** Embeddings share the same slot pools (background priority by default). */
  async embed(
    target: InferenceTarget,
    input: string[],
    options: { priority: number; signal?: AbortSignal; dimensions?: number },
  ): Promise<EmbeddingsResult & { queueWaitMs: number; durationMs: number }> {
    if (!target.adapter.embed) {
      throw new InferenceError('BAD_REQUEST', `${target.providerName} does not provide embeddings`);
    }
    const lease = await this.scheduler.acquire({
      pool: target.pool,
      priority: options.priority,
      maxQueueSize: this.limits.maxQueueSize,
      maxWaitMs: this.limits.maxQueueWaitMs,
      signal: options.signal,
    });
    const start = Date.now();
    try {
      const result = await target.adapter.embed({
        model: target.modelName,
        input,
        dimensions: options.dimensions,
        signal: options.signal,
      });
      await this.health.reportSuccess(target.providerId).catch(() => undefined);
      return { ...result, queueWaitMs: lease.waitedMs, durationMs: Date.now() - start };
    } catch (raw) {
      const err = normalizeError(raw, options.signal);
      if (err.providerFault) await this.health.reportFailure(target.providerId).catch(() => undefined);
      throw err;
    } finally {
      await lease.release();
    }
  }
}
