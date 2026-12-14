import { describe, expect, it } from 'vitest';
import { estimateTokens, trimToContextWindow } from './context';
import { InferenceError } from './errors';
import { assertSafePublicUrl, isPrivateAddress } from './net';
import { parseNdjson, parseSse } from './streams';
import type { ChatMessage } from './types';

async function* chunks(...parts: string[]): AsyncGenerator<Uint8Array> {
  const enc = new TextEncoder();
  for (const p of parts) yield enc.encode(p);
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe('stream parsers', () => {
  it('parses NDJSON split across chunk boundaries', async () => {
    const out = await collect(parseNdjson(chunks('{"a":1}\n{"b"', ':2}\n\n{"c":3}')));
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  it('parses SSE frames, events, comments and CRLF', async () => {
    const out = await collect(
      parseSse(chunks(': ping\r\n\r\nevent: delta\r\ndata: {"x"', ':1}\r\n\r\ndata: line1\ndata: line2\n\ndata: [DONE]\n\n')),
    );
    expect(out).toEqual([
      { event: 'delta', data: '{"x":1}' },
      { event: null, data: 'line1\nline2' },
      { event: null, data: '[DONE]' },
    ]);
  });

  it('handles multi-byte characters split between chunks', async () => {
    const bytes = new TextEncoder().encode('data: héllo 世界\n\n');
    async function* split() {
      yield bytes.slice(0, 8);
      yield bytes.slice(8);
    }
    const out = await collect(parseSse(split()));
    expect(out[0]?.data).toBe('héllo 世界');
  });
});

describe('token estimation and context trimming', () => {
  it('counts CJK characters roughly one token each', () => {
    expect(estimateTokens('你好世界')).toBe(4);
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(35))).toBe(10);
  });

  const msg = (role: ChatMessage['role'], len: number): ChatMessage => ({ role, content: 'x'.repeat(len) });

  it('keeps the system prompt and the newest turns that fit', () => {
    const messages = [msg('system', 70), msg('user', 3500), msg('assistant', 3500), msg('user', 350)];
    const res = trimToContextWindow(messages, { contextWindow: 1600, reserveOutputTokens: 512 });
    expect(res.messages[0]?.role).toBe('system');
    expect(res.messages.at(-1)?.content.length).toBe(350);
    expect(res.droppedCount).toBeGreaterThan(0);
    expect(res.estimatedInputTokens).toBeLessThanOrEqual(1600 - 512);
  });

  it('never starts the window with an assistant turn', () => {
    const messages = [msg('user', 7000), msg('assistant', 700), msg('user', 70)];
    const res = trimToContextWindow(messages, { contextWindow: 1024, reserveOutputTokens: 256 });
    expect(res.messages[0]?.role).toBe('user');
  });

  it('throws CONTEXT_TOO_LONG when the newest message alone does not fit', () => {
    expect(() => trimToContextWindow([msg('user', 100_000)], { contextWindow: 2048, reserveOutputTokens: 512 })).toThrow(
      InferenceError,
    );
  });
});

describe('SSRF guards', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1'])(
    'treats %s as private',
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('treats %s as public', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );

  it('rejects internal or insecure provider URLs', () => {
    for (const url of [
      'http://api.openai.com/v1',
      'https://localhost:11434',
      'https://ollama:11434',
      'https://169.254.169.254/latest',
      'https://[::1]/',
      'https://user:pass@api.example.com',
      'https://metadata.google.internal',
    ]) {
      expect(() => assertSafePublicUrl(url), url).toThrow();
    }
    expect(assertSafePublicUrl('https://api.openai.com/v1').hostname).toBe('api.openai.com');
  });
});
