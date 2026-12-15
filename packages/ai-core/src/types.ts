import type { ModelCapability, ProviderType } from '@xy/shared';

/**
 * Provider-neutral contracts. Adapters translate these to each vendor's wire format, so the
 * rest of the platform never branches on provider type. Moving from CPU Ollama to a GPU box or
 * vLLM is a configuration change: a new provider row, same code path.
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatParams {
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  stop?: string[];
  /**
   * Thinking mode for reasoning-capable models. `undefined` sends nothing, which matters
   * because some servers reject the flag for models without the capability.
   */
  reasoning?: boolean;
  /** Fixed per model (Ollama reloads the model when num_ctx changes). */
  contextWindow?: number;
  /** Ollama keep_alive, e.g. "10m"; "0" unloads right after the request. */
  keepAlive?: string;
  /**
   * Ask for JSON matching this JSON Schema where the provider supports constrained output
   * (Ollama `format`, OpenAI-style `response_format`, Gemini `responseJsonSchema`). Callers
   * must still validate the output: some providers only get the instruction in the prompt.
   */
  responseFormat?: ResponseFormat;
}

export interface ResponseFormat {
  name: string;
  schema: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  params: ChatParams;
  signal?: AbortSignal;
}

export type FinishReason = 'stop' | 'length' | 'cancelled' | 'error' | 'other';

export type ChatChunk =
  | { type: 'delta'; content: string }
  | { type: 'reasoning'; content: string }
  | {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      /** Pure generation time when the provider reports it (Ollama eval_duration). */
      generationMs?: number;
    }
  | { type: 'finish'; reason: FinishReason };

export interface EmbeddingsRequest {
  model: string;
  input: string[];
  dimensions?: number;
  signal?: AbortSignal;
}

export interface EmbeddingsResult {
  vectors: number[][];
  inputTokens: number | null;
}

export interface DiscoveredModel {
  name: string;
  displayName?: string;
  capabilities: ModelCapability[];
  contextWindow?: number;
  maxOutputTokens?: number;
  sizeBytes?: number;
  details?: Record<string, unknown>;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  version: string | null;
}

export interface ProviderAdapter {
  readonly type: ProviderType;
  chatStream(request: ChatRequest): AsyncIterable<ChatChunk>;
  /** Absent when the provider has no embeddings API (e.g. Anthropic). */
  embed?(request: EmbeddingsRequest): Promise<EmbeddingsResult>;
  listModels(signal?: AbortSignal): Promise<DiscoveredModel[]>;
  testConnection(signal?: AbortSignal): Promise<ConnectionTestResult>;
}

export interface ProviderConfig {
  type: ProviderType;
  baseUrl: string;
  apiKey?: string | null;
  headers?: Record<string, string>;
  /** Max time to the first byte, and max idle gap between streamed chunks. */
  timeoutMs: number;
  /**
   * Platform providers (configured by super admins) may target the internal network, e.g.
   * http://ollama:11434. Organization providers may not (SSRF protection).
   */
  allowPrivateNetwork: boolean;
}
