import type { ChatStreamEvent } from '@xy/shared';
import { ApiError, authorizedFetch, toApiError, type RequestOptions } from './api-client';

export interface SseFrame {
  event: string;
  data: string;
  id?: string;
}

/**
 * Incremental Server-Sent Events parser (WHATWG event-stream rules, minus `retry`).
 * Feed it arbitrary text chunks; it returns the frames completed so far.
 */
export function createSseParser() {
  let buffer = '';

  const parseBlock = (block: string): SseFrame | null => {
    let event = 'message';
    let id: string | undefined;
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
      else if (field === 'id') id = value;
    }
    if (data.length === 0) return null; // comment-only or empty frame
    return { event, data: data.join('\n'), ...(id !== undefined ? { id } : {}) };
  };

  return {
    push(chunk: string): SseFrame[] {
      buffer += chunk.replace(/\r\n?/g, '\n');
      const frames: SseFrame[] = [];
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const frame = parseBlock(block);
        if (frame) frames.push(frame);
      }
      return frames;
    },
    /** Parse whatever is left once the stream ends (servers should end with a blank line, but be lenient). */
    flush(): SseFrame[] {
      const rest = buffer;
      buffer = '';
      if (!rest.trim()) return [];
      const frame = parseBlock(rest);
      return frame ? [frame] : [];
    },
  };
}

export async function* readSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const frame of parser.push(decoder.decode(value, { stream: true }))) yield frame;
    }
    for (const frame of parser.push(decoder.decode())) yield frame;
    for (const frame of parser.flush()) yield frame;
  } finally {
    reader.releaseLock();
  }
}

const CHAT_EVENTS = new Set<ChatStreamEvent['event']>(['meta', 'status', 'delta', 'reasoning', 'model', 'done', 'error']);

export function frameToChatEvent(frame: SseFrame): ChatStreamEvent | null {
  if (!CHAT_EVENTS.has(frame.event as ChatStreamEvent['event'])) return null;
  try {
    return { event: frame.event, data: JSON.parse(frame.data) } as ChatStreamEvent;
  } catch {
    return null;
  }
}

/**
 * GETs an event-stream endpoint with the normal auth headers (EventSource cannot send them) and
 * yields raw frames until the server ends the stream. Errors before the stream opens are thrown
 * as ApiError.
 */
export async function* streamEvents(
  path: string,
  options: { signal?: AbortSignal; fetchImpl?: RequestOptions['fetchImpl'] } = {},
): AsyncGenerator<SseFrame> {
  const res = await authorizedFetch(path, {
    method: 'GET',
    headers: { Accept: 'text/event-stream' },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('text/event-stream')) {
    if (res.ok) throw new ApiError(res.status, 'UNKNOWN', 'Expected an event stream from the server');
    throw await toApiError(res);
  }
  if (!res.body) throw new ApiError(res.status, 'UNKNOWN', 'Empty response stream');
  yield* readSseStream(res.body);
}

/**
 * POSTs to a chat streaming endpoint and yields typed events as they arrive. Errors that happen
 * before the stream opens (validation, auth, queue full…) are thrown as ApiError.
 */
export async function* streamChat(
  path: string,
  body: unknown,
  options: { signal?: AbortSignal; fetchImpl?: RequestOptions['fetchImpl'] } = {},
): AsyncGenerator<ChatStreamEvent> {
  const res = await authorizedFetch(path, {
    method: 'POST',
    body,
    headers: { Accept: 'text/event-stream' },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('text/event-stream')) {
    if (res.ok) throw new ApiError(res.status, 'UNKNOWN', 'Expected an event stream from the server');
    throw await toApiError(res);
  }
  if (!res.body) throw new ApiError(res.status, 'UNKNOWN', 'Empty response stream');
  for await (const frame of readSseStream(res.body)) {
    const evt = frameToChatEvent(frame);
    if (evt) yield evt;
  }
}
