import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  GenerationFailure,
  InferenceError,
  PRIORITY,
  type ChatMessage,
  type InferenceTarget,
} from '@xy/ai-core';
import type { Message } from '@xy/database';
import { recordUsage } from '@xy/platform';
import type { ChatStreamModelRef, ErrorCode } from '@xy/shared';
import { toMessageDto } from '../lib/dto';
import { AppError, badRequest, notFound } from '../lib/errors';
import { SseStream } from '../lib/sse';
import type { TenantContext } from '../plugins/auth';

export const DEFAULT_TITLE = 'New chat';
const HISTORY_LIMIT = 200;
const LOCK_TTL_MS = 15 * 60_000;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

export type TurnMode =
  | { kind: 'send'; content: string }
  | { kind: 'regenerate' }
  | { kind: 'edit'; messageId: string; content: string };

export function systemPrompt(now = new Date()): string {
  return [
    `You are XY AI, a helpful and accurate assistant. Today's date is ${now.toISOString().slice(0, 10)}.`,
    'Answer in the language the user writes in. Use Markdown when it improves readability.',
    'If you are not sure about something, say so instead of guessing. Never invent facts, figures or business data.',
  ].join('\n');
}

export function deriveTitle(content: string): string {
  const firstLine = (content.trim().split('\n')[0] ?? '').replace(/\s+/g, ' ').trim();
  if (!firstLine) return DEFAULT_TITLE;
  if (firstLine.length <= 60) return firstLine;
  const cut = firstLine.slice(0, 60);
  const space = cut.lastIndexOf(' ');
  return `${space > 30 ? cut.slice(0, space) : cut}…`;
}

const modelRef = (t: InferenceTarget): ChatStreamModelRef => ({ id: t.modelId, alias: t.alias, displayName: t.displayName });

/** Map stored messages to model input: failed or empty assistant turns are left out. */
export function toChatHistory(messages: Message[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === 'USER') out.push({ role: 'user', content: m.content });
    else if (m.role === 'ASSISTANT' && m.content && m.status !== 'FAILED') out.push({ role: 'assistant', content: m.content });
  }
  return out;
}

/**
 * One chat turn: validate and resolve the model *before* opening the stream (so those errors
 * are normal JSON responses), persist the user side, stream the reply through the inference
 * gateway, then persist the result and the usage entry.
 */
export async function runConversationTurn(
  request: FastifyRequest,
  reply: FastifyReply,
  tenant: TenantContext,
  conversationId: string,
  mode: TurnMode,
  requestedModelId: string | undefined,
): Promise<void> {
  const { deps } = request.server;
  const { db } = deps;
  const conversation = await db.conversation.findFirst({
    where: { id: conversationId, organizationId: tenant.organizationId, userId: tenant.userId! },
  });
  if (!conversation) throw notFound('Conversation');

  let targets: InferenceTarget[];
  if (requestedModelId) {
    targets = await deps.router.resolve(tenant.organizationId, { modelId: requestedModelId }, 'chat');
  } else {
    try {
      targets = await deps.router.resolve(tenant.organizationId, conversation.modelId ? { modelId: conversation.modelId } : null, 'chat');
    } catch (err) {
      // The conversation's previous model may have been disabled since; use the default instead.
      if (!(err instanceof InferenceError) || !conversation.modelId) throw err;
      targets = await deps.router.resolve(tenant.organizationId, null, 'chat');
    }
  }
  const primary = targets[0]!;

  const lockKey = `xy:gen-lock:${conversation.id}`;
  const lockToken = randomUUID();
  if (!(await deps.redis.set(lockKey, lockToken, 'PX', LOCK_TTL_MS, 'NX'))) {
    throw new AppError('GENERATION_IN_PROGRESS', 'A reply is already being generated in this conversation');
  }
  const releaseLock = () => deps.redis.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken).catch(() => undefined);

  let assistant: Message;
  let userMessage: Message | null = null;
  let removedIds: string[] = [];
  try {
    const now = Date.now();
    ({ assistant, userMessage, removedIds } = await db.$transaction(async (tx) => {
      let user: Message | null = null;
      let removed: string[] = [];
      if (mode.kind === 'send') {
        user = await tx.message.create({
          data: { conversationId, organizationId: tenant.organizationId, role: 'USER', content: mode.content, createdAt: new Date(now) },
        });
      } else if (mode.kind === 'edit') {
        const target = await tx.message.findFirst({ where: { id: mode.messageId, conversationId } });
        if (!target || target.role !== 'USER') throw badRequest('Only your own messages can be edited');
        const later = await tx.message.findMany({
          where: {
            conversationId,
            OR: [{ createdAt: { gt: target.createdAt } }, { createdAt: target.createdAt, id: { gt: target.id } }],
          },
          select: { id: true },
        });
        removed = later.map((m) => m.id);
        if (removed.length) await tx.message.deleteMany({ where: { id: { in: removed } } });
        user = await tx.message.update({ where: { id: target.id }, data: { content: mode.content } });
      } else {
        const last = await tx.message.findFirst({ where: { conversationId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
        if (!last) throw badRequest('There is nothing to regenerate yet');
        if (last.role === 'ASSISTANT') {
          removed = [last.id];
          await tx.message.delete({ where: { id: last.id } });
        } else if (last.role !== 'USER') {
          throw badRequest('There is nothing to regenerate');
        }
      }
      // The assistant row is created up front so its id can key cancellation and usage.
      const created = await tx.message.create({
        data: {
          conversationId,
          organizationId: tenant.organizationId,
          role: 'ASSISTANT',
          content: '',
          status: 'QUEUED',
          modelId: primary.modelId,
          modelName: primary.displayName,
          createdAt: new Date(now + 1),
        },
      });
      const retitle = mode.kind !== 'regenerate' && conversation.title === DEFAULT_TITLE ? { title: deriveTitle(mode.content) } : {};
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: new Date(now + 1), modelId: primary.modelId, ...retitle },
      });
      return { assistant: created, userMessage: user, removedIds: removed };
    }));
  } catch (err) {
    await releaseLock();
    throw err;
  }

  const recent = await db.message.findMany({
    where: { conversationId, id: { not: assistant.id } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: HISTORY_LIMIT,
  });
  const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt() }, ...toChatHistory(recent.reverse())];

  const sse = new SseStream(request, reply);
  const controller = new AbortController();
  deps.cancellations.register(assistant.id, controller);
  sse.onClientClose(() => controller.abort(new DOMException('Client disconnected', 'AbortError')));

  sse.event('meta', {
    conversationId,
    userMessage: userMessage ? toMessageDto(userMessage) : null,
    assistantMessageId: assistant.id,
    removedMessageIds: removedIds,
    model: modelRef(primary),
  });
  sse.event('status', { status: 'PREPARING_CONTEXT' });

  const usageBase = {
    organizationId: tenant.organizationId,
    idempotencyKey: `msg:${assistant.id}`,
    kind: 'CHAT' as const,
    source: 'DASHBOARD' as const,
    userId: tenant.userId,
    conversationId,
    messageId: assistant.id,
  };

  let generating = false;
  try {
    const result = await deps.gateway.generate({
      targets,
      messages,
      priority: PRIORITY.INTERACTIVE,
      signal: controller.signal,
      onEvent: (e) => {
        switch (e.type) {
          case 'queued':
            sse.event('status', { status: 'QUEUED', queuePosition: e.position });
            break;
          case 'started':
            sse.event('status', { status: 'PROCESSING' });
            void db.message.update({ where: { id: assistant.id }, data: { status: 'PROCESSING' } }).catch(() => undefined);
            break;
          case 'fallback':
            sse.event('model', { model: modelRef(e.to), reason: e.reason });
            break;
          case 'reasoning':
            sse.event('reasoning', { content: e.content });
            break;
          case 'delta':
            if (!generating) {
              generating = true;
              sse.event('status', { status: 'GENERATING' });
            }
            sse.event('delta', { content: e.content });
            break;
        }
      },
    });
    const status = result.cancelled ? 'CANCELLED' : 'COMPLETED';
    const final = await db.message.update({
      where: { id: assistant.id },
      data: {
        content: result.content,
        reasoning: result.reasoning || null,
        status,
        modelId: result.target.modelId,
        modelName: result.target.displayName,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        ttftMs: result.ttftMs,
        durationMs: result.durationMs,
        tokensPerSecond: result.tokensPerSecond,
      },
    });
    await recordUsage(db, {
      ...usageBase,
      status: result.cancelled ? 'CANCELLED' : 'SUCCEEDED',
      target: result.target,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      queueWaitMs: result.queueWaitMs,
      ttftMs: result.ttftMs,
      durationMs: result.durationMs,
      tokensPerSecond: result.tokensPerSecond,
      estimatedCostUsd: result.estimatedCostUsd,
    });
    sse.event('status', { status });
    sse.event('done', { message: toMessageDto(final) });
  } catch (err) {
    const failure = err instanceof GenerationFailure ? err : null;
    const ie: InferenceError =
      failure?.error ?? (err instanceof InferenceError ? err : new InferenceError('INTERNAL_ERROR', 'The reply could not be generated'));
    if (!failure && !(err instanceof InferenceError)) request.log.error({ err }, 'chat turn failed');
    else if (ie.code !== 'CANCELLED') request.log.warn({ code: ie.code, message: ie.message }, 'chat generation failed');

    const cancelled = ie.code === 'CANCELLED';
    const final = await db.message
      .update({
        where: { id: assistant.id },
        data: {
          status: cancelled ? 'CANCELLED' : 'FAILED',
          content: failure?.partialContent ?? '',
          errorCode: cancelled ? null : ie.code,
          errorMessage: cancelled ? null : ie.message.slice(0, 1000),
          modelId: failure?.target?.modelId ?? primary.modelId,
          modelName: failure?.target?.displayName ?? primary.displayName,
          durationMs: failure?.durationMs ?? null,
        },
      })
      .catch(() => null);
    if (!cancelled) {
      await recordUsage(db, {
        ...usageBase,
        status: 'FAILED',
        target: failure?.target ?? primary,
        queueWaitMs: failure?.queueWaitMs ?? null,
        durationMs: failure?.durationMs ?? null,
        errorCode: ie.code,
        errorMessage: ie.message,
      }).catch((e) => request.log.error({ err: e }, 'failed to record usage'));
    }
    if (cancelled && final) {
      sse.event('status', { status: 'CANCELLED' });
      sse.event('done', { message: toMessageDto(final) });
    } else {
      sse.event('status', { status: 'FAILED' });
      sse.event('error', { code: ie.code as ErrorCode, message: ie.message, message_id: assistant.id });
    }
  } finally {
    deps.cancellations.unregister(assistant.id);
    await releaseLock();
    sse.end();
  }
}
