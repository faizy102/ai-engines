import { z } from 'zod';
import { GENERATION_STATUSES, MESSAGE_ROLES } from '../enums';
import { ERROR_HTTP_STATUS, type ErrorCode } from '../errors';
import { isoDateTime, paginationQuery, queryBoolean } from './common';

export const MAX_MESSAGE_CHARS = 32_000;

export const conversationDto = z.object({
  id: z.uuid(),
  title: z.string(),
  isPinned: z.boolean(),
  archivedAt: isoDateTime.nullable(),
  modelId: z.uuid().nullable(),
  lastMessageAt: isoDateTime,
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type ConversationDto = z.infer<typeof conversationDto>;

export const messageDto = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  role: z.enum(MESSAGE_ROLES),
  content: z.string(),
  /** Thinking output from reasoning models, kept separate from the answer. */
  reasoning: z.string().nullable(),
  status: z.enum(GENERATION_STATUSES).nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  modelId: z.uuid().nullable(),
  modelName: z.string().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  ttftMs: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  tokensPerSecond: z.number().nullable(),
  feedback: z.number().int().nullable(),
  createdAt: isoDateTime,
});
export type MessageDto = z.infer<typeof messageDto>;

export const listConversationsQuery = paginationQuery.extend({
  search: z.string().trim().max(200).optional(),
  archived: queryBoolean.optional(),
});
export type ListConversationsQuery = z.input<typeof listConversationsQuery>;

export const createConversationBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  modelId: z.uuid().optional(),
});
export type CreateConversationBody = z.input<typeof createConversationBody>;

export const updateConversationBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    isPinned: z.boolean(),
    archived: z.boolean(),
  })
  .partial();
export type UpdateConversationBody = z.input<typeof updateConversationBody>;

export const conversationDetailDto = z.object({
  conversation: conversationDto,
  messages: z.array(messageDto),
});
export type ConversationDetailDto = z.infer<typeof conversationDetailDto>;

export const sendMessageBody = z.object({
  content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  modelId: z.uuid().optional(),
});
export type SendMessageBody = z.input<typeof sendMessageBody>;

export const regenerateBody = z.object({ modelId: z.uuid().optional() });
export type RegenerateBody = z.input<typeof regenerateBody>;

export const editMessageBody = sendMessageBody;
export type EditMessageBody = z.input<typeof editMessageBody>;

export const messageParams = z.object({ id: z.uuid(), messageId: z.uuid() });

export const feedbackBody = z.object({
  rating: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
  comment: z.string().trim().max(2000).optional(),
});
export type FeedbackBody = z.input<typeof feedbackBody>;

// ---------- Chat streaming protocol (Server-Sent Events) ----------
//
// POST /v1/conversations/:id/messages, .../regenerate and .../messages/:messageId/edit
// respond with `text/event-stream`. Each frame is `event: <name>\ndata: <json>\n\n`.
// Validation and authorization failures are returned as normal JSON errors *before* the stream opens.

export interface ChatStreamModelRef {
  id: string;
  alias: string;
  displayName: string;
}

export type ChatStreamEvent =
  | {
      event: 'meta';
      data: {
        conversationId: string;
        userMessage: MessageDto | null;
        assistantMessageId: string;
        /** Messages removed by an edit or regenerate; clients should drop them. */
        removedMessageIds: string[];
        model: ChatStreamModelRef;
      };
    }
  | {
      event: 'status';
      data: { status: (typeof GENERATION_STATUSES)[number]; queuePosition?: number; detail?: string };
    }
  | { event: 'delta'; data: { content: string } }
  | { event: 'reasoning'; data: { content: string } }
  | { event: 'model'; data: { model: ChatStreamModelRef; reason: string } }
  | { event: 'done'; data: { message: MessageDto } }
  | { event: 'error'; data: { code: ErrorCode; message: string; message_id?: string } };

export type ChatStreamEventName = ChatStreamEvent['event'];

export const CHAT_STREAM_ERROR_STATUS = ERROR_HTTP_STATUS;
