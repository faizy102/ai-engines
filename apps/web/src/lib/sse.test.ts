import { describe, expect, it } from 'vitest';
import { ApiError } from './api-client';
import { createSseParser, frameToChatEvent, readSseStream, streamChat, streamEvents } from './sse';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of gen) out.push(x);
  return out;
}

describe('createSseParser', () => {
  it('parses complete frames', () => {
    const p = createSseParser();
    expect(p.push('event: delta\ndata: {"content":"Hi"}\n\n')).toEqual([{ event: 'delta', data: '{"content":"Hi"}' }]);
  });

  it('handles frames split mid-line across chunks', () => {
    const p = createSseParser();
    expect(p.push('event: del')).toEqual([]);
    expect(p.push('ta\ndata: {"con')).toEqual([]);
    expect(p.push('tent":"x"}\n')).toEqual([]);
    expect(p.push('\nevent: status\ndata: {}\n\n')).toEqual([
      { event: 'delta', data: '{"content":"x"}' },
      { event: 'status', data: '{}' },
    ]);
  });

  it('joins multi-line data with newlines', () => {
    const p = createSseParser();
    expect(p.push('data: line1\ndata: line2\n\n')).toEqual([{ event: 'message', data: 'line1\nline2' }]);
  });

  it('ignores comment frames and comment lines', () => {
    const p = createSseParser();
    expect(p.push(': ping\n\n')).toEqual([]);
    expect(p.push(': keepalive\nevent: delta\ndata: {"content":"a"}\n\n')).toEqual([
      { event: 'delta', data: '{"content":"a"}' },
    ]);
  });

  it('normalizes CRLF line endings', () => {
    const p = createSseParser();
    expect(p.push('event: done\r\ndata: {}\r\n\r\n')).toEqual([{ event: 'done', data: '{}' }]);
  });

  it('keeps a single leading space only', () => {
    const p = createSseParser();
    expect(p.push('data:  two spaces\n\n')).toEqual([{ event: 'message', data: ' two spaces' }]);
  });

  it('flushes a trailing frame without a blank line', () => {
    const p = createSseParser();
    p.push('event: done\ndata: {"ok":true}');
    expect(p.flush()).toEqual([{ event: 'done', data: '{"ok":true}' }]);
  });
});

describe('readSseStream', () => {
  it('decodes multi-byte characters split across chunks', async () => {
    const bytes = new TextEncoder().encode('data: héllo 👋\n\n');
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 8));
        c.enqueue(bytes.slice(8, 15));
        c.enqueue(bytes.slice(15));
        c.close();
      },
    });
    const frames = await collect(readSseStream(stream));
    expect(frames).toEqual([{ event: 'message', data: 'héllo 👋' }]);
  });
});

describe('frameToChatEvent', () => {
  it('drops unknown events and bad JSON', () => {
    expect(frameToChatEvent({ event: 'unknown', data: '{}' })).toBeNull();
    expect(frameToChatEvent({ event: 'delta', data: 'not json' })).toBeNull();
    expect(frameToChatEvent({ event: 'delta', data: '{"content":"x"}' })).toEqual({
      event: 'delta',
      data: { content: 'x' },
    });
  });
});

describe('streamChat', () => {
  it('yields typed events from an event-stream response', async () => {
    const fetchImpl = async () =>
      new Response(streamOf(['event: status\ndata: {"status":"QUEUED","queuePosition":2}\n\n', ': ping\n\n', 'event: delta\ndata: {"content":"Hel"}\n\nevent: delta\ndata: {"content":"lo"}\n\n']), {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    const events = await collect(streamChat('/v1/conversations/x/messages', { content: 'hi' }, { fetchImpl }));
    expect(events.map((e) => e.event)).toEqual(['status', 'delta', 'delta']);
    expect(events[0]).toEqual({ event: 'status', data: { status: 'QUEUED', queuePosition: 2 } });
  });

  it('throws ApiError when the server answers with a JSON error before streaming', async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ error: { code: 'QUEUE_FULL', message: 'Inference queue is full' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    const gen = streamChat('/v1/conversations/x/messages', { content: 'hi' }, { fetchImpl });
    await expect(gen.next()).rejects.toMatchObject({ name: 'ApiError', code: 'QUEUE_FULL', status: 503 });
    expect(ApiError).toBeDefined();
  });
});

describe('streamEvents', () => {
  it('GETs an event stream with Accept: text/event-stream and yields raw frames', async () => {
    let seen: { method?: string; accept?: string } = {};
    const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen = { method: init?.method, accept: headers.Accept };
      return new Response(streamOf(['event: progress\ndata: {"status":"RUNNING"}\n\n', 'event: done\ndata: {"status":"COMPLETED"}\n\n']), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    const frames = await collect(streamEvents('/v1/jobs/x/events', { fetchImpl }));
    expect(seen).toEqual({ method: 'GET', accept: 'text/event-stream' });
    expect(frames).toEqual([
      { event: 'progress', data: '{"status":"RUNNING"}' },
      { event: 'done', data: '{"status":"COMPLETED"}' },
    ]);
  });

  it('throws ApiError for a JSON error response', async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Job not found' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    await expect(streamEvents('/v1/jobs/x/events', { fetchImpl }).next()).rejects.toMatchObject({ name: 'ApiError', code: 'NOT_FOUND' });
  });
});
