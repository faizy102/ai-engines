import type { Message } from '@xy/database';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TITLE, deriveTitle, toChatHistory } from '../services/chat';
import { slugify } from '../services/organizations';
import { decodeCursor, encodeCursor, pageOf } from './pagination';

describe('cursor pagination', () => {
  it('round-trips opaque cursors and rejects tampered ones', () => {
    const c = encodeCursor({ id: 'abc', at: '2026-01-01T00:00:00.000Z' });
    expect(decodeCursor(c)).toEqual({ id: 'abc', at: '2026-01-01T00:00:00.000Z' });
    expect(decodeCursor(undefined)).toBeNull();
    expect(() => decodeCursor('not base64 json')).toThrow(/Invalid cursor/);
    expect(() => decodeCursor(Buffer.from('[1,2]').toString('base64url'))).toThrow(/Invalid cursor/);
  });

  it('splits the look-ahead row into a next cursor', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const page = pageOf(rows, 2, (r) => ({ id: r.id }));
    expect(page.data).toEqual([{ id: 1 }, { id: 2 }]);
    expect(decodeCursor(page.nextCursor!)).toEqual({ id: 2 });
    expect(pageOf(rows, 3, (r) => ({ id: r.id })).nextCursor).toBeNull();
  });
});

describe('conversation helpers', () => {
  it('derives a short title from the first line of the first message', () => {
    expect(deriveTitle('  Plan the   Q3 roadmap\nwith details')).toBe('Plan the Q3 roadmap');
    expect(deriveTitle('   ')).toBe(DEFAULT_TITLE);
    const long = deriveTitle('Summarize the following meeting notes about the migration of our billing platform');
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/\s…$/);
  });

  it('leaves failed and empty assistant turns out of the model history', () => {
    const msg = (role: Message['role'], content: string, status: Message['status'] = null) => ({ role, content, status }) as Message;
    const history = toChatHistory([
      msg('USER', 'one'),
      msg('ASSISTANT', 'reply one', 'COMPLETED'),
      msg('USER', 'two'),
      msg('ASSISTANT', 'broken', 'FAILED'),
      msg('USER', 'three'),
      msg('ASSISTANT', '', 'CANCELLED'),
      msg('ASSISTANT', 'partial', 'CANCELLED'),
    ]);
    expect(history).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'reply one' },
      { role: 'user', content: 'two' },
      { role: 'user', content: 'three' },
      { role: 'assistant', content: 'partial' },
    ]);
  });

  it('makes URL-safe organization slugs', () => {
    expect(slugify('Ünïcode Café & Co.')).toBe('unicode-cafe-co');
    expect(slugify('!!!')).toBe('org');
    expect(slugify('a'.repeat(100))).toHaveLength(48);
  });
});
