import type { ChatMessage } from './types';
import { InferenceError } from './errors';

/**
 * Cheap token estimate used for context budgeting before a request is sent. Provider-reported
 * counts are used for accounting afterwards. CJK scripts tokenize closer to one token per
 * character; other text averages roughly 3.5 characters per token across common tokenizers.
 */
const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/g;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK)?.length ?? 0;
  const rest = text.length - cjk;
  return Math.ceil(cjk + rest / 3.5);
}

const PER_MESSAGE_OVERHEAD = 4;

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content) + PER_MESSAGE_OVERHEAD, 0);
}

export interface TrimOptions {
  contextWindow: number;
  /** Tokens reserved for the reply. */
  reserveOutputTokens: number;
}

export interface TrimResult {
  messages: ChatMessage[];
  droppedCount: number;
  estimatedInputTokens: number;
}

/**
 * Keep system messages and the newest turns that fit the budget. Older turns are dropped
 * whole (never split mid-message) so the model never sees a truncated message. Throws
 * CONTEXT_TOO_LONG if the newest message alone cannot fit.
 */
export function trimToContextWindow(messages: readonly ChatMessage[], options: TrimOptions): TrimResult {
  const budget = Math.max(256, options.contextWindow - options.reserveOutputTokens);
  const system = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');

  let used = estimateMessagesTokens(system);
  const kept: ChatMessage[] = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const m = rest[i]!;
    const cost = estimateTokens(m.content) + PER_MESSAGE_OVERHEAD;
    if (used + cost > budget) break;
    kept.unshift(m);
    used += cost;
  }

  if (rest.length > 0 && kept.length === 0) {
    throw new InferenceError(
      'CONTEXT_TOO_LONG',
      `The message is too long for this model's context window (${options.contextWindow} tokens).`,
    );
  }
  // Never start the window with an assistant turn: some chat templates reject it.
  while (kept.length > 1 && kept[0]!.role === 'assistant') {
    used -= estimateTokens(kept[0]!.content) + PER_MESSAGE_OVERHEAD;
    kept.shift();
  }

  return {
    messages: [...system, ...kept],
    droppedCount: rest.length - kept.length,
    estimatedInputTokens: used,
  };
}
