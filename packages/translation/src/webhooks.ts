import { createHmac, timingSafeEqual } from 'node:crypto';
import { providerFetch } from '@xy/ai-core';
import { decryptSecret } from '@xy/authentication';
import { jobDto } from './jobs';
import type { TranslationRuntime } from './runtime';

/**
 * Signed job callbacks.
 *
 *   POST <callback_url>
 *   Content-Type: application/json
 *   XY-Event: translation.job.finished
 *   XY-Delivery: <delivery id, stable across retries>
 *   XY-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * Receivers verify the signature over the raw body, reject timestamps older than a few
 * minutes, and de-duplicate by XY-Delivery (deliveries are retried until a 2xx arrives).
 */

export const WEBHOOK_EVENT = 'translation.job.finished';

export function signWebhook(secret: string, body: string, timestamp: number): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

/** Verifies an XY-Signature header (for receivers and tests). */
export function verifyWebhookSignature(secret: string, body: string, header: string, toleranceSec = 300, now = Date.now()): boolean {
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return false;
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = Buffer.from(signWebhook(secret, body, t).split('v1=')[1]!, 'hex');
  const got = Buffer.from(parts.v1, 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export interface DeliveryResult {
  delivered: boolean;
  skipped?: string;
  status?: number;
  error?: string;
}

/**
 * Delivers the finished-job callback once. Throws when the attempt failed and should be
 * retried; on the final attempt the failure is recorded instead.
 */
export async function deliverJobWebhook(rt: TranslationRuntime, jobId: string, deliveryId: string, finalAttempt: boolean): Promise<DeliveryResult> {
  const { db } = rt;
  const job = await db.translationJob.findUnique({ where: { id: jobId } });
  if (!job) return { delivered: false, skipped: 'job not found' };
  if (job.callbackStatus !== 'PENDING') return { delivered: false, skipped: `callback status ${job.callbackStatus ?? 'none'}` };
  const settings = await db.translationSettings.findUnique({ where: { organizationId: job.organizationId } });
  const url = job.callbackUrl ?? settings?.webhookUrl ?? null;
  const encrypted = job.encryptedCallbackSecret ?? settings?.encryptedWebhookSecret ?? null;
  if (!url) {
    await db.translationJob.update({ where: { id: jobId }, data: { callbackStatus: null } });
    return { delivered: false, skipped: 'no callback URL' };
  }
  if (!encrypted) {
    await db.translationJob.update({ where: { id: jobId }, data: { callbackStatus: 'FAILED', callbackError: 'No signing secret is configured' } });
    return { delivered: false, skipped: 'no signing secret' };
  }

  const body = JSON.stringify({ id: deliveryId, type: WEBHOOK_EVENT, created_at: new Date().toISOString(), data: jobDto(job, url) });
  const signature = signWebhook(decryptSecret(encrypted, rt.keyring), body, Math.floor(Date.now() / 1000));
  let error: string | null = null;
  let status: number | undefined;
  try {
    const res = await providerFetch(
      url,
      {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'XY-Translate-Webhooks/1',
          'xy-event': WEBHOOK_EVENT,
          'xy-delivery': deliveryId,
          'xy-signature': signature,
        },
        body,
      },
      { allowPrivateNetwork: rt.allowPrivateWebhooks, timeoutMs: 10_000, providerLabel: 'Webhook' },
    );
    status = res.response.status;
    await res.response.body?.cancel().catch(() => undefined);
    res.done();
    if (status < 200 || status >= 300) error = `HTTP ${status}`;
  } catch (err) {
    error = (err as Error).message;
  }

  if (!error) {
    await db.translationJob.update({ where: { id: jobId }, data: { callbackStatus: 'DELIVERED', callbackAttempts: { increment: 1 }, callbackError: null } });
    return { delivered: true, status };
  }
  await db.translationJob.update({
    where: { id: jobId },
    data: { callbackAttempts: { increment: 1 }, callbackError: error.slice(0, 500), ...(finalAttempt ? { callbackStatus: 'FAILED' } : {}) },
  });
  if (finalAttempt) return { delivered: false, status, error };
  throw new Error(`Webhook delivery failed: ${error}`);
}
