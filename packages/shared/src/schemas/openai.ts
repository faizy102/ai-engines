import { z } from 'zod';

/**
 * OpenAI-compatible request shapes (subset). These endpoints deliberately use OpenAI's
 * snake_case field names so existing SDKs work unchanged.
 */

const textPart = z.object({ type: z.literal('text'), text: z.string() });

export const openAiMessage = z.object({
  role: z.enum(['system', 'developer', 'user', 'assistant']),
  content: z.union([z.string(), z.array(textPart)]).nullable(),
  name: z.string().max(64).optional(),
});

export const chatCompletionRequest = z.object({
  model: z.string().min(1).max(200),
  messages: z.array(openAiMessage).min(1).max(500),
  stream: z.boolean().optional().default(false),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: z.number().int().min(1).max(200_000).optional(),
  max_completion_tokens: z.number().int().min(1).max(200_000).optional(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  user: z.string().max(256).optional(),
});
export type ChatCompletionRequest = z.input<typeof chatCompletionRequest>;

export const embeddingsRequest = z.object({
  model: z.string().min(1).max(200),
  input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(256)]),
  encoding_format: z.enum(['float']).optional(),
  dimensions: z.number().int().min(1).max(4096).optional(),
  user: z.string().max(256).optional(),
});
export type EmbeddingsRequest = z.input<typeof embeddingsRequest>;
