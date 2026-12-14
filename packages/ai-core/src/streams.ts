/**
 * Incremental parsers for the two streaming formats providers use:
 * newline-delimited JSON (Ollama) and Server-Sent Events (OpenAI, Anthropic, Gemini).
 * Both tolerate chunks split at arbitrary byte boundaries.
 */

export interface SseFrame {
  event: string | null;
  data: string;
}

export async function* iterateLines(
  body: AsyncIterable<Uint8Array>,
  onChunk?: () => void,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    onChunk?.();
    buffer += decoder.decode(chunk, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      let line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      yield line;
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) yield buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
}

export async function* parseNdjson<T = unknown>(
  body: AsyncIterable<Uint8Array>,
  onChunk?: () => void,
): AsyncGenerator<T> {
  for await (const line of iterateLines(body, onChunk)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    yield JSON.parse(trimmed) as T;
  }
}

export async function* parseSse(body: AsyncIterable<Uint8Array>, onChunk?: () => void): AsyncGenerator<SseFrame> {
  let event: string | null = null;
  let data: string[] = [];
  for await (const line of iterateLines(body, onChunk)) {
    if (line === '') {
      if (data.length > 0) yield { event, data: data.join('\n') };
      event = null;
      data = [];
      continue;
    }
    if (line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length > 0) yield { event, data: data.join('\n') };
}
