import type { InferenceTarget } from '@xy/ai-core';
import type { Database } from '@xy/database';
import type { RequestSource, UsageKind, UsageStatus } from '@xy/shared';

export interface UsageEntry {
  organizationId: string;
  /** Stable per logical request (e.g. the assistant message id or a client Idempotency-Key). */
  idempotencyKey: string;
  kind: UsageKind;
  source: RequestSource;
  status: UsageStatus;
  userId?: string | null;
  apiKeyId?: string | null;
  conversationId?: string | null;
  messageId?: string | null;
  target?: InferenceTarget | null;
  modelNameFallback?: string;
  /** Provider label when there is no inference target (e.g. the MT service). */
  providerNameFallback?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Translation usage. */
  segments?: number;
  characters?: number;
  words?: number;
  cachedSegments?: number;
  queueWaitMs?: number | null;
  ttftMs?: number | null;
  durationMs?: number | null;
  tokensPerSecond?: number | null;
  estimatedCostUsd?: number;
  errorCode?: string | null;
  errorMessage?: string | null;
}

/**
 * Appends to the usage ledger. ON CONFLICT DO NOTHING on (organization_id, idempotency_key)
 * guarantees a retried or replayed request is never counted twice. Returns false when the
 * entry already existed.
 */
export async function recordUsage(db: Database, e: UsageEntry): Promise<boolean> {
  const res = await db.usageRecord.createMany({
    skipDuplicates: true,
    data: [
      {
        organizationId: e.organizationId,
        idempotencyKey: e.idempotencyKey.slice(0, 128),
        kind: e.kind,
        source: e.source,
        status: e.status,
        userId: e.userId ?? null,
        apiKeyId: e.apiKeyId ?? null,
        conversationId: e.conversationId ?? null,
        messageId: e.messageId ?? null,
        providerId: e.target?.providerId ?? null,
        modelId: e.target?.modelId ?? null,
        providerType: e.target?.providerType ?? null,
        providerName: e.target?.providerName ?? e.providerNameFallback ?? null,
        modelName: e.target?.alias ?? e.modelNameFallback ?? 'unknown',
        inputTokens: Math.max(0, Math.round(e.inputTokens ?? 0)),
        outputTokens: Math.max(0, Math.round(e.outputTokens ?? 0)),
        segments: Math.max(0, Math.round(e.segments ?? 0)),
        characters: Math.max(0, Math.round(e.characters ?? 0)),
        words: Math.max(0, Math.round(e.words ?? 0)),
        cachedSegments: Math.max(0, Math.round(e.cachedSegments ?? 0)),
        queueWaitMs: e.queueWaitMs ?? null,
        ttftMs: e.ttftMs ?? null,
        durationMs: e.durationMs ?? null,
        tokensPerSecond: e.tokensPerSecond ?? null,
        estimatedCostUsd: e.estimatedCostUsd ?? 0,
        errorCode: e.errorCode ?? null,
        errorMessage: e.errorMessage?.slice(0, 500) ?? null,
      },
    ],
  });
  return res.count > 0;
}
