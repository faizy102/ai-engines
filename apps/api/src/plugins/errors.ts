import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError } from 'fastify-type-provider-zod';
import { InferenceError } from '@xy/ai-core';
import { ERROR_HTTP_STATUS, type ApiErrorBody, type ErrorCode } from '@xy/shared';
import { AppError } from '../lib/errors';

function body(request: FastifyRequest, code: ErrorCode, message: string, details?: unknown): ApiErrorBody {
  return { error: { code, message, ...(details !== undefined ? { details } : {}), requestId: request.id } };
}

/** Every error leaves the API in the standard `{ error: { code, message, ... } }` shape. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send(body(request, err.code, err.message, err.details));
    }
    if (err instanceof InferenceError) {
      return reply.status(ERROR_HTTP_STATUS[err.code]).send(body(request, err.code, err.message));
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      const details = err.validation.map((v) => ({
        location: err.validationContext,
        path: v.instancePath.replace(/^\//, '').replace(/\//g, '.'),
        message: v.message,
      }));
      return reply.status(400).send(body(request, 'VALIDATION_ERROR', 'Request validation failed', details));
    }
    if (isResponseSerializationError(err)) {
      request.log.error({ err, cause: err.cause }, 'response failed schema serialization');
      return reply.status(500).send(body(request, 'INTERNAL_ERROR', 'Something went wrong'));
    }
    const fe = err as FastifyError & { code?: string };
    if (fe.statusCode === 429) {
      return reply.status(429).send(body(request, 'RATE_LIMITED', 'Too many requests. Please slow down.'));
    }
    if (fe.code === 'P2002') return reply.status(409).send(body(request, 'CONFLICT', 'A record with these values already exists'));
    if (fe.code === 'P2025') return reply.status(404).send(body(request, 'NOT_FOUND', 'Resource not found'));
    if (fe.statusCode === 413) return reply.status(413).send(body(request, 'PAYLOAD_TOO_LARGE', 'Request body too large'));
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return reply.status(fe.statusCode).send(body(request, 'BAD_REQUEST', fe.message));
    }
    request.log.error({ err }, 'unhandled error');
    return reply.status(500).send(body(request, 'INTERNAL_ERROR', 'Something went wrong'));
  });

  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send(body(request, 'NOT_FOUND', `Route ${request.method} ${request.url.split('?')[0]} not found`));
  });
}
