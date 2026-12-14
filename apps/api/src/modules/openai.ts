import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { GenerationFailure, InferenceError, PRIORITY, type ChatMessage, type InferenceTarget } from '@xy/ai-core';
import { modelUsability, recordUsage, visibleTo } from '@xy/platform';
import { chatCompletionRequest, embeddingsRequest, ERROR_HTTP_STATUS } from '@xy/shared';
import { SseStream } from '../lib/sse';
import { requireTenant, type TenantContext } from '../plugins/auth';

/**
 * OpenAI-compatible surface so existing SDKs and tools can use XY AI by changing the base URL.
 * Requests go through the same router, policy checks, scheduler and usage ledger as the dashboard.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function openAiError(code: string, message: string, type = 'invalid_request_error') {
  return { error: { message, type, code } };
}

function idempotencyKey(request: FastifyRequest, prefix: string): string {
  const header = request.headers['idempotency-key'];
  if (typeof header === 'string' && /^[A-Za-z0-9._:-]{8,100}$/.test(header)) return `${prefix}:idem:${header}`;
  return `${prefix}:req:${request.id}`;
}

function toChatMessages(messages: Array<{ role: string; content: string | Array<{ type: 'text'; text: string }> | null }>): ChatMessage[] {
  return messages.map((m) => ({
    role: m.role === 'developer' || m.role === 'system' ? 'system' : m.role === 'assistant' ? 'assistant' : 'user',
    content: typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text).join('\n'),
  }));
}

const priorityFor = (t: TenantContext) => (t.source === 'API' ? PRIORITY.API : PRIORITY.INTERACTIVE);
const finishReason = (r: string) => (r === 'length' ? 'length' : 'stop');

export const openAiRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const { db } = deps;
  const tags = ['openai-compatible'];

  const resolve = (t: TenantContext, model: string, capability: 'chat' | 'embeddings') =>
    deps.router.resolve(t.organizationId, UUID_RE.test(model) ? { modelId: model } : { alias: model }, capability);

  app.get('/models', { schema: { tags, summary: 'List usable models (OpenAI format)' } }, async (request) => {
    const t = await requireTenant(request, 'models:read', { allowApiKey: true });
    const org = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
    const rows = await db.aiModel.findMany({
      where: { ...visibleTo(t.organizationId), isEnabled: true, provider: { isEnabled: true } },
      include: { provider: true },
      orderBy: { alias: 'asc' },
    });
    return {
      object: 'list',
      data: rows
        .filter((m) => modelUsability(m, org).usable)
        .map((m) => ({
          id: m.alias,
          object: 'model',
          created: Math.floor(m.createdAt.getTime() / 1000),
          owned_by: m.provider.name,
          xy_id: m.id,
          xy_display_name: m.displayName,
          xy_capabilities: m.capabilities,
          xy_context_window: m.contextWindow,
          xy_self_hosted: m.provider.isSelfHosted,
        })),
    };
  });

  app.post(
    '/chat/completions',
    { schema: { tags, summary: 'Chat completions (OpenAI-compatible, supports stream: true)', body: chatCompletionRequest } },
    async (request, reply) => {
      const t = await requireTenant(request, 'chat:use', { allowApiKey: true });
      const body = request.body;
      let targets: InferenceTarget[];
      try {
        targets = await resolve(t, body.model, 'chat');
      } catch (err) {
        if (err instanceof InferenceError) {
          return reply.status(ERROR_HTTP_STATUS[err.code]).send(openAiError(err.code, err.message));
        }
        throw err;
      }
      const id = `chatcmpl-${randomUUID().replace(/-/g, '')}`;
      const created = Math.floor(Date.now() / 1000);
      const usageBase = {
        organizationId: t.organizationId,
        idempotencyKey: idempotencyKey(request, 'chat'),
        kind: 'CHAT' as const,
        source: t.source,
        userId: t.userId,
        apiKeyId: t.apiKeyId,
      };
      const params = {
        temperature: body.temperature,
        topP: body.top_p,
        maxOutputTokens: body.max_completion_tokens ?? body.max_tokens,
        stop: typeof body.stop === 'string' ? [body.stop] : body.stop,
      };
      const controller = new AbortController();
      const messages = toChatMessages(body.messages);

      const record = async (result: Awaited<ReturnType<typeof deps.gateway.generate>>) =>
        recordUsage(db, {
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
      const recordFailure = async (err: unknown) => {
        const failure = err instanceof GenerationFailure ? err : null;
        const ie = failure?.error ?? (err instanceof InferenceError ? err : new InferenceError('INTERNAL_ERROR', 'Generation failed'));
        if (ie.code !== 'CANCELLED') {
          await recordUsage(db, {
            ...usageBase,
            status: 'FAILED',
            target: failure?.target ?? targets[0],
            queueWaitMs: failure?.queueWaitMs ?? null,
            durationMs: failure?.durationMs ?? null,
            errorCode: ie.code,
            errorMessage: ie.message,
          }).catch(() => undefined);
        }
        if (!(err instanceof GenerationFailure) && !(err instanceof InferenceError)) request.log.error({ err }, 'chat completion failed');
        return ie;
      };

      if (!body.stream) {
        // ServerResponse 'close' before finish means the client went away: stop generating.
        reply.raw.on('close', () => {
          if (!reply.raw.writableFinished) controller.abort();
        });
        try {
          const result = await deps.gateway.generate({ targets, messages, params, priority: priorityFor(t), signal: controller.signal });
          await record(result);
          return {
            id,
            object: 'chat.completion',
            created,
            model: result.target.alias,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: result.content, ...(result.reasoning ? { reasoning_content: result.reasoning } : {}) },
                finish_reason: finishReason(result.finishReason),
              },
            ],
            usage: {
              prompt_tokens: result.inputTokens,
              completion_tokens: result.outputTokens,
              total_tokens: result.inputTokens + result.outputTokens,
            },
          };
        } catch (err) {
          const ie = await recordFailure(err);
          return reply.status(ERROR_HTTP_STATUS[ie.code]).send(openAiError(ie.code, ie.message, 'server_error'));
        }
      }

      const sse = new SseStream(request, reply);
      sse.onClientClose(() => controller.abort());
      let model = targets[0]!.alias;
      const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      });
      sse.data(chunk({ role: 'assistant', content: '' }));
      try {
        const result = await deps.gateway.generate({
          targets,
          messages,
          params,
          priority: priorityFor(t),
          signal: controller.signal,
          onEvent: (e) => {
            if (e.type === 'fallback') model = e.to.alias;
            else if (e.type === 'delta') sse.data(chunk({ content: e.content }));
            else if (e.type === 'reasoning') sse.data(chunk({ reasoning_content: e.content }));
          },
        });
        await record(result);
        sse.data(chunk({}, finishReason(result.finishReason)));
        if (body.stream_options?.include_usage) {
          sse.data({
            id,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [],
            usage: {
              prompt_tokens: result.inputTokens,
              completion_tokens: result.outputTokens,
              total_tokens: result.inputTokens + result.outputTokens,
            },
          });
        }
      } catch (err) {
        const ie = await recordFailure(err);
        sse.data(openAiError(ie.code, ie.message, 'server_error'));
      } finally {
        sse.data('[DONE]');
        sse.end();
      }
      return reply;
    },
  );

  app.post(
    '/embeddings',
    { schema: { tags, summary: 'Create embeddings (OpenAI-compatible)', body: embeddingsRequest } },
    async (request, reply) => {
      const t = await requireTenant(request, 'embeddings:use', { allowApiKey: true });
      const body = request.body;
      const input = typeof body.input === 'string' ? [body.input] : body.input;
      let target: InferenceTarget;
      try {
        [target] = (await resolve(t, body.model, 'embeddings')) as [InferenceTarget];
      } catch (err) {
        if (err instanceof InferenceError) return reply.status(ERROR_HTTP_STATUS[err.code]).send(openAiError(err.code, err.message));
        throw err;
      }
      const usageBase = {
        organizationId: t.organizationId,
        idempotencyKey: idempotencyKey(request, 'emb'),
        kind: 'EMBEDDING' as const,
        source: t.source,
        userId: t.userId,
        apiKeyId: t.apiKeyId,
        target,
      };
      try {
        const res = await deps.gateway.embed(target, input, { priority: priorityFor(t), dimensions: body.dimensions });
        const tokens = res.inputTokens ?? input.reduce((n, s) => n + Math.ceil(s.length / 4), 0);
        await recordUsage(db, {
          ...usageBase,
          status: 'SUCCEEDED',
          inputTokens: tokens,
          queueWaitMs: res.queueWaitMs,
          durationMs: res.durationMs,
          estimatedCostUsd: (tokens * (target.pricing.inputPer1M ?? 0)) / 1_000_000,
        });
        return {
          object: 'list',
          model: target.alias,
          data: res.vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })),
          usage: { prompt_tokens: tokens, total_tokens: tokens },
        };
      } catch (err) {
        const ie = err instanceof InferenceError ? err : new InferenceError('INTERNAL_ERROR', 'Embedding failed');
        await recordUsage(db, { ...usageBase, status: 'FAILED', errorCode: ie.code, errorMessage: ie.message }).catch(() => undefined);
        return reply.status(ERROR_HTTP_STATUS[ie.code]).send(openAiError(ie.code, ie.message, 'server_error'));
      }
    },
  );
};
