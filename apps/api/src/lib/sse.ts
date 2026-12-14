import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Server-Sent Events writer over a hijacked Fastify reply.
 *
 * Headers already set on the reply (CORS, security headers, X-Request-Id) are carried over,
 * because hijacking bypasses Fastify's onSend hooks. A comment ping every 15 s keeps proxies
 * from closing idle streams while a CPU model is still processing the prompt.
 */
export class SseStream {
  private closed = false;
  private readonly ping: NodeJS.Timeout;
  private readonly closeHandlers: Array<() => void> = [];

  constructor(
    private readonly request: FastifyRequest,
    private readonly reply: FastifyReply,
  ) {
    reply.hijack();
    const headers = { ...reply.getHeaders() } as Record<string, string | number | string[]>;
    delete headers['content-length'];
    reply.raw.writeHead(200, {
      ...headers,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    reply.raw.flushHeaders?.();
    this.ping = setInterval(() => this.comment('ping'), 15_000);
    this.ping.unref();
    reply.raw.on('close', () => {
      const clientGone = !reply.raw.writableFinished;
      this.closed = true;
      clearInterval(this.ping);
      if (clientGone) for (const h of this.closeHandlers) h();
    });
  }

  /** Called if the client disconnects before the stream is finished. */
  onClientClose(handler: () => void): void {
    this.closeHandlers.push(handler);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  event(name: string, data: unknown): void {
    if (this.closed) return;
    this.reply.raw.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** Unnamed `data:` frame (OpenAI-compatible streaming). */
  data(payload: unknown): void {
    if (this.closed) return;
    this.reply.raw.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`);
  }

  comment(text: string): void {
    if (this.closed) return;
    this.reply.raw.write(`: ${text}\n\n`);
  }

  end(): void {
    clearInterval(this.ping);
    if (!this.closed) {
      this.closed = true;
      this.reply.raw.end();
    }
    this.request.log.debug({ url: this.request.url }, 'sse stream ended');
  }
}
