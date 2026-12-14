import type { FastifyRequest } from 'fastify';
import type { Prisma } from '@xy/database';

export interface AuditEntry {
  organizationId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Prisma.InputJsonObject;
  /** Override the actor derived from the request (e.g. failed logins have no session). */
  actorUserId?: string | null;
}

/**
 * Append an audit event. Audit writes never fail the business operation: errors are logged.
 * Never put secrets or message content in metadata.
 */
export async function audit(request: FastifyRequest, entry: AuditEntry): Promise<void> {
  const auth = request.auth;
  const actorUserId = entry.actorUserId !== undefined ? entry.actorUserId : auth.kind === 'user' ? auth.userId : null;
  const actorApiKeyId = auth.kind === 'apiKey' ? auth.apiKeyId : null;
  try {
    await request.server.deps.db.auditLog.create({
      data: {
        organizationId: entry.organizationId ?? null,
        actorType: actorApiKeyId ? 'API_KEY' : actorUserId ? 'USER' : 'SYSTEM',
        actorUserId,
        actorApiKeyId,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        metadata: entry.metadata ?? {},
        ipAddress: request.ip?.slice(0, 64) ?? null,
        userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
      },
    });
  } catch (err) {
    request.log.error({ err, action: entry.action }, 'failed to write audit log');
  }
}
