import { describe, expect, it } from 'vitest';
import { ERROR_HTTP_STATUS } from './errors';
import {
  chatCompletionRequest,
  MAX_MESSAGE_CHARS,
  paginationQuery,
  queryBoolean,
  registerBody,
  sendMessageBody,
  updateOrganizationBody,
  usageSummaryDto,
} from './index';

describe('API contract schemas', () => {
  it('normalizes emails and enforces the password policy on registration', () => {
    const ok = registerBody.parse({ name: ' Ada ', email: 'Ada@Example.COM', password: 'long-enough-pw', organizationName: 'Acme' });
    expect(ok.email).toBe('ada@example.com');
    expect(ok.name).toBe('Ada');
    expect(registerBody.safeParse({ name: 'Ada', email: 'ada@example.com', password: 'short', organizationName: 'Acme' }).success).toBe(false);
    expect(registerBody.safeParse({ name: 'Ada', email: 'not-an-email', password: 'long-enough-pw', organizationName: 'Acme' }).success).toBe(false);
  });

  it('trims chat messages and rejects empty or oversized ones', () => {
    expect(sendMessageBody.parse({ content: '  hi  ' }).content).toBe('hi');
    expect(sendMessageBody.safeParse({ content: '   ' }).success).toBe(false);
    expect(sendMessageBody.safeParse({ content: 'x'.repeat(MAX_MESSAGE_CHARS + 1) }).success).toBe(false);
    expect(sendMessageBody.safeParse({ content: 'hi', modelId: 'not-a-uuid' }).success).toBe(false);
  });

  it('accepts OpenAI chat requests, including content-part arrays', () => {
    const req = chatCompletionRequest.parse({
      model: 'qwen3.5:4b',
      messages: [
        { role: 'developer', content: 'Be brief' },
        { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
      ],
    });
    expect(req.stream).toBe(false);
    expect(chatCompletionRequest.safeParse({ model: 'm', messages: [] }).success).toBe(false);
    expect(chatCompletionRequest.safeParse({ model: 'm', messages: [{ role: 'tool', content: 'x' }] }).success).toBe(false);
    expect(chatCompletionRequest.safeParse({ model: 'm', messages: [{ role: 'user', content: 'x' }], temperature: 3 }).success).toBe(false);
  });

  it('coerces and bounds pagination and boolean query parameters', () => {
    expect(paginationQuery.parse({})).toEqual({ limit: 20 });
    expect(paginationQuery.parse({ limit: '50' }).limit).toBe(50);
    expect(paginationQuery.safeParse({ limit: '1000' }).success).toBe(false);
    expect(queryBoolean.parse('1')).toBe(true);
    expect(queryBoolean.parse('false')).toBe(false);
    expect(queryBoolean.safeParse('yes').success).toBe(false);
  });

  it('bounds organization settings', () => {
    expect(updateOrganizationBody.parse({})).toEqual({});
    expect(updateOrganizationBody.safeParse({ conversationRetentionDays: 0 }).success).toBe(false);
    expect(updateOrganizationBody.parse({ conversationRetentionDays: null }).conversationRetentionDays).toBeNull();
  });

  it('reports success rate as a fraction', () => {
    const base = usageSummaryDto.shape;
    expect(base.successRate.safeParse(0.95).success).toBe(true);
    expect(base.successRate.safeParse(95).success).toBe(false);
  });
});

describe('error codes', () => {
  it('map to valid HTTP statuses', () => {
    for (const [code, status] of Object.entries(ERROR_HTTP_STATUS)) {
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(600);
    }
    expect(ERROR_HTTP_STATUS.UNAUTHENTICATED).toBe(401);
    expect(ERROR_HTTP_STATUS.FORBIDDEN).toBe(403);
    expect(ERROR_HTTP_STATUS.NOT_FOUND).toBe(404);
    expect(ERROR_HTTP_STATUS.QUEUE_FULL).toBe(503);
  });
});
