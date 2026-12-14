import type { WorkerContext } from '../context';

const STALE_GENERATION_MS = 15 * 60_000;

/**
 * Housekeeping and data-retention enforcement:
 *  - expired/revoked refresh tokens and long-expired invitations are deleted;
 *  - generations left mid-flight by a crashed API process are marked FAILED;
 *  - organizations with a conversation retention policy have older conversations purged.
 */
export async function runCleanup(ctx: WorkerContext) {
  const { db } = ctx;
  const now = Date.now();

  const tokens = await db.refreshToken.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: new Date(now - 86_400_000) } }, { revokedAt: { lt: new Date(now - 7 * 86_400_000) } }],
    },
  });
  const invitations = await db.invitation.deleteMany({
    where: { expiresAt: { lt: new Date(now - 30 * 86_400_000) }, acceptedAt: null },
  });
  const stale = await db.message.updateMany({
    where: {
      role: 'ASSISTANT',
      status: { in: ['QUEUED', 'PREPARING_CONTEXT', 'SEARCHING_KNOWLEDGE', 'PROCESSING', 'EXECUTING_TOOL', 'GENERATING'] },
      updatedAt: { lt: new Date(now - STALE_GENERATION_MS) },
    },
    data: { status: 'FAILED', errorCode: 'INTERRUPTED', errorMessage: 'The generation was interrupted. Please regenerate.' },
  });

  let retained = 0;
  const orgs = await db.organization.findMany({
    where: { conversationRetentionDays: { not: null } },
    select: { id: true, conversationRetentionDays: true },
  });
  for (const org of orgs) {
    const cutoff = new Date(now - org.conversationRetentionDays! * 86_400_000);
    const res = await db.conversation.deleteMany({ where: { organizationId: org.id, lastMessageAt: { lt: cutoff } } });
    retained += res.count;
    if (res.count > 0) {
      await db.auditLog.create({
        data: {
          organizationId: org.id,
          actorType: 'SYSTEM',
          action: 'retention.conversations_purged',
          metadata: { count: res.count, olderThanDays: org.conversationRetentionDays },
        },
      });
    }
  }

  return {
    refreshTokensDeleted: tokens.count,
    invitationsDeleted: invitations.count,
    staleGenerationsFailed: stale.count,
    conversationsPurged: retained,
  };
}
