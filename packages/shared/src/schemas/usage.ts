import { z } from 'zod';
import { PROVIDER_TYPES, REQUEST_SOURCES, USAGE_KINDS, USAGE_STATUSES } from '../enums';
import { isoDateTime, paginationQuery } from './common';

export const usageQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  interval: z.enum(['hour', 'day']).default('day'),
});
export type UsageQuery = z.input<typeof usageQuery>;

export const usageSummaryDto = z.object({
  requests: z.number().int(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  cancelled: z.number().int(),
  /** Fraction of requests that succeeded, 0–1 (null when there were none). */
  successRate: z.number().min(0).max(1).nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  avgDurationMs: z.number().nullable(),
  avgTtftMs: z.number().nullable(),
  avgTokensPerSecond: z.number().nullable(),
  avgQueueWaitMs: z.number().nullable(),
  estimatedCostUsd: z.number(),
  activeUsers: z.number().int(),
});
export type UsageSummaryDto = z.infer<typeof usageSummaryDto>;

export const usageSeriesPointDto = z.object({
  bucket: isoDateTime,
  requests: z.number().int(),
  failed: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  avgDurationMs: z.number().nullable(),
  avgTtftMs: z.number().nullable(),
});
export type UsageSeriesPointDto = z.infer<typeof usageSeriesPointDto>;

export const usageByModelDto = z.object({
  modelName: z.string(),
  providerType: z.enum(PROVIDER_TYPES).nullable(),
  requests: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  avgTokensPerSecond: z.number().nullable(),
  estimatedCostUsd: z.number(),
});
export type UsageByModelDto = z.infer<typeof usageByModelDto>;

export const usageResponse = z.object({
  from: isoDateTime,
  to: isoDateTime,
  interval: z.enum(['hour', 'day']),
  summary: usageSummaryDto,
  series: z.array(usageSeriesPointDto),
  byModel: z.array(usageByModelDto),
});
export type UsageResponse = z.infer<typeof usageResponse>;

export const usageRecordsQuery = paginationQuery.extend({
  status: z.enum(USAGE_STATUSES).optional(),
});
export type UsageRecordsQuery = z.input<typeof usageRecordsQuery>;

export const usageRecordDto = z.object({
  id: z.uuid(),
  kind: z.enum(USAGE_KINDS),
  source: z.enum(REQUEST_SOURCES),
  status: z.enum(USAGE_STATUSES),
  modelName: z.string(),
  providerName: z.string().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  /** Translation usage (0 for other kinds). */
  segments: z.number().int(),
  characters: z.number().int(),
  words: z.number().int(),
  durationMs: z.number().int().nullable(),
  ttftMs: z.number().int().nullable(),
  queueWaitMs: z.number().int().nullable(),
  tokensPerSecond: z.number().nullable(),
  estimatedCostUsd: z.number(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  actorName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type UsageRecordDto = z.infer<typeof usageRecordDto>;
