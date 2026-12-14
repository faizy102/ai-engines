import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Prisma } from '@xy/database';
import { modelUsability } from '@xy/platform';
import {
  conversationDetailDto,
  conversationDto,
  createConversationBody,
  editMessageBody,
  feedbackBody,
  idParams,
  listConversationsQuery,
  messageDto,
  messageParams,
  okResponse,
  paginated,
  regenerateBody,
  sendMessageBody,
  TERMINAL_GENERATION_STATUSES,
  updateConversationBody,
} from '@xy/shared';
import { toConversationDto, toMessageDto } from '../lib/dto';
import { badRequest, notFound } from '../lib/errors';
import { decodeCursor, pageOf } from '../lib/pagination';
import { requireTenant, type TenantContext } from '../plugins/auth';
import { DEFAULT_TITLE, runConversationTurn } from '../services/chat';

export const conversationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const { db } = deps;
  const tags = ['conversations'];

  /** Users only ever see their own conversations, inside the active organization. */
  const ownWhere = (t: TenantContext) => ({ organizationId: t.organizationId, userId: t.userId! });

  async function loadOwn(t: TenantContext, id: string) {
    const c = await db.conversation.findFirst({ where: { id, ...ownWhere(t) } });
    if (!c) throw notFound('Conversation');
    return c;
  }

  async function validateModel(t: TenantContext, modelId: string | undefined) {
    if (!modelId) return;
    const model = await deps.router.findVisible(t.organizationId, { modelId });
    if (!model) throw badRequest('Unknown model');
    const org = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
    const u = modelUsability(model, org, 'chat');
    if (!u.usable) throw badRequest(`This model cannot be used: ${u.reason}`);
  }

  app.get(
    '/conversations',
    { schema: { tags, summary: 'List your conversations (pinned first)', querystring: listConversationsQuery, response: { 200: paginated(conversationDto) } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      const { search, archived, limit } = request.query;
      const cursor = decodeCursor<{ p: boolean; t: string; id: string }>(request.query.cursor);
      const and: Prisma.ConversationWhereInput[] = [ownWhere(t), { archivedAt: archived ? { not: null } : null }];
      if (search) {
        and.push({
          OR: [
            { title: { contains: search, mode: 'insensitive' } },
            { messages: { some: { content: { contains: search, mode: 'insensitive' } } } },
          ],
        });
      }
      if (cursor) {
        const at = new Date(cursor.t);
        const sameBucket = [{ isPinned: cursor.p, lastMessageAt: { lt: at } }, { isPinned: cursor.p, lastMessageAt: at, id: { lt: cursor.id } }];
        and.push({ OR: cursor.p ? [{ isPinned: false }, ...sameBucket] : sameBucket });
      }
      const rows = await db.conversation.findMany({
        where: { AND: and },
        orderBy: [{ isPinned: 'desc' }, { lastMessageAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });
      const page = pageOf(rows, limit, (c) => ({ p: c.isPinned, t: c.lastMessageAt.toISOString(), id: c.id }));
      return { data: page.data.map(toConversationDto), nextCursor: page.nextCursor };
    },
  );

  app.post(
    '/conversations',
    { schema: { tags, summary: 'Start a conversation', body: createConversationBody, response: { 200: conversationDto } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      await validateModel(t, request.body.modelId);
      const c = await db.conversation.create({
        data: {
          organizationId: t.organizationId,
          userId: t.userId!,
          title: request.body.title ?? DEFAULT_TITLE,
          modelId: request.body.modelId ?? null,
        },
      });
      return toConversationDto(c);
    },
  );

  app.get(
    '/conversations/:id',
    { schema: { tags, summary: 'Conversation with its messages', params: idParams, response: { 200: conversationDetailDto } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      const c = await loadOwn(t, request.params.id);
      const messages = await db.message.findMany({
        where: { conversationId: c.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 2000,
      });
      return { conversation: toConversationDto(c), messages: messages.map(toMessageDto) };
    },
  );

  app.patch(
    '/conversations/:id',
    { schema: { tags, summary: 'Rename, pin or archive', params: idParams, body: updateConversationBody, response: { 200: conversationDto } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      const c = await loadOwn(t, request.params.id);
      const { title, isPinned, archived } = request.body;
      const updated = await db.conversation.update({
        where: { id: c.id },
        data: {
          ...(title !== undefined ? { title } : {}),
          ...(isPinned !== undefined ? { isPinned } : {}),
          ...(archived !== undefined ? { archivedAt: archived ? (c.archivedAt ?? new Date()) : null } : {}),
        },
      });
      return toConversationDto(updated);
    },
  );

  app.delete(
    '/conversations/:id',
    { schema: { tags, summary: 'Delete a conversation', params: idParams, response: { 200: okResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      const c = await loadOwn(t, request.params.id);
      await db.conversation.delete({ where: { id: c.id } });
      return { ok: true as const };
    },
  );

  // ---------------- Streaming turns ----------------

  app.post(
    '/conversations/:id/messages',
    { schema: { tags, summary: 'Send a message; streams the reply (SSE)', params: idParams, body: sendMessageBody } },
    async (request, reply) => {
      const t = await requireTenant(request, 'chat:use');
      await runConversationTurn(request, reply, t, request.params.id, { kind: 'send', content: request.body.content }, request.body.modelId);
      return reply;
    },
  );

  app.post(
    '/conversations/:id/regenerate',
    { schema: { tags, summary: 'Regenerate the last reply (SSE)', params: idParams, body: regenerateBody } },
    async (request, reply) => {
      const t = await requireTenant(request, 'chat:use');
      await runConversationTurn(request, reply, t, request.params.id, { kind: 'regenerate' }, request.body.modelId);
      return reply;
    },
  );

  app.post(
    '/conversations/:id/messages/:messageId/edit',
    { schema: { tags, summary: 'Edit a message and regenerate from it (SSE)', params: messageParams, body: editMessageBody } },
    async (request, reply) => {
      const t = await requireTenant(request, 'chat:use');
      await runConversationTurn(
        request,
        reply,
        t,
        request.params.id,
        { kind: 'edit', messageId: request.params.messageId, content: request.body.content },
        request.body.modelId,
      );
      return reply;
    },
  );

  app.post(
    '/conversations/:id/messages/:messageId/cancel',
    { schema: { tags, summary: 'Stop a generation', params: messageParams, response: { 200: okResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      await loadOwn(t, request.params.id);
      const m = await db.message.findFirst({ where: { id: request.params.messageId, conversationId: request.params.id } });
      if (!m) throw notFound('Message');
      if (m.status && !TERMINAL_GENERATION_STATUSES.includes(m.status)) await deps.cancellations.cancel(m.id);
      return { ok: true as const };
    },
  );

  app.post(
    '/conversations/:id/messages/:messageId/feedback',
    { schema: { tags, summary: 'Rate a reply', params: messageParams, body: feedbackBody, response: { 200: messageDto } } },
    async (request) => {
      const t = await requireTenant(request, 'chat:use');
      await loadOwn(t, request.params.id);
      const m = await db.message.findFirst({ where: { id: request.params.messageId, conversationId: request.params.id, role: 'ASSISTANT' } });
      if (!m) throw notFound('Message');
      const updated = await db.message.update({
        where: { id: m.id },
        data: { feedback: request.body.rating === 0 ? null : request.body.rating, feedbackComment: request.body.comment ?? null },
      });
      return toMessageDto(updated);
    },
  );
};
