import type { Redis } from 'ioredis';

const CHANNEL = 'xy:cancel';

/**
 * Lets any API instance cancel a generation running on any other instance. Each process keeps
 * its own in-flight AbortControllers; a cancel request aborts locally and broadcasts the id.
 */
export class CancellationRegistry {
  private readonly local = new Map<string, AbortController>();

  constructor(
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) {
    void this.subscriber.subscribe(CHANNEL).catch(() => undefined);
    this.subscriber.on('message', (channel, id) => {
      if (channel === CHANNEL) this.local.get(id)?.abort(new DOMException('Cancelled by user', 'AbortError'));
    });
  }

  register(id: string, controller: AbortController): void {
    this.local.set(id, controller);
  }

  unregister(id: string): void {
    this.local.delete(id);
  }

  async cancel(id: string): Promise<void> {
    this.local.get(id)?.abort(new DOMException('Cancelled by user', 'AbortError'));
    await this.publisher.publish(CHANNEL, id);
  }

  async close(): Promise<void> {
    for (const c of this.local.values()) c.abort();
    this.local.clear();
    this.subscriber.disconnect();
  }
}
