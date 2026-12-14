import dns, { type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch, type Dispatcher, type RequestInit, type Response } from 'undici';
import { InferenceError, isAbortError } from './errors';

/**
 * Outbound HTTP for provider adapters (and, from Phase 3, tool calls).
 *
 * SSRF defence for tenant-configured URLs:
 *  1. Static check: plain http and IP literals in private ranges are rejected up front.
 *  2. Connect-time check: a custom DNS lookup refuses to connect when *any* resolved address is
 *     private, which also defeats DNS rebinding (the check runs on the address actually used).
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blocked.check(mapped[1]!, 'ipv4');
    return blocked.check(address, 'ipv6');
  }
  return true; // not an IP: treat as unsafe
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

/** Static validation of a tenant-supplied URL. DNS is enforced again at connect time. */
export function assertSafePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Invalid URL');
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('Only https:// URLs are allowed');
  if (url.username || url.password) throw new UnsafeUrlError('Credentials in URLs are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new UnsafeUrlError('Private or reserved IP addresses are not allowed');
  } else {
    const lower = host.toLowerCase();
    if (
      lower === 'localhost' ||
      lower.endsWith('.localhost') ||
      lower.endsWith('.local') ||
      lower.endsWith('.internal') ||
      !lower.includes('.')
    ) {
      throw new UnsafeUrlError('Internal hostnames are not allowed');
    }
  }
  return url;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

function guardedLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    const list = addresses as LookupAddress[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad || list.length === 0) {
      const e = new Error(`Blocked connection to private address for ${hostname}`) as NodeJS.ErrnoException;
      e.code = 'EBLOCKED';
      return callback(e, '');
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0]!.address, list[0]!.family);
  });
}

let publicAgent: Agent | undefined;
let internalAgent: Agent | undefined;

function dispatcherFor(allowPrivateNetwork: boolean): Dispatcher {
  if (allowPrivateNetwork) {
    internalAgent ??= new Agent({ keepAliveTimeout: 30_000, connections: 32 });
    return internalAgent;
  }
  publicAgent ??= new Agent({
    keepAliveTimeout: 30_000,
    connections: 64,
    connect: { lookup: guardedLookup as never },
  });
  return publicAgent;
}

export interface HttpOptions {
  allowPrivateNetwork: boolean;
  /** Time allowed until response headers arrive. */
  timeoutMs: number;
  signal?: AbortSignal;
  /** Name used in error messages. */
  providerLabel: string;
}

export interface TimedResponse {
  response: Response;
  /** Abort signal that fires on caller cancel or idle timeout; pass to body readers. */
  signal: AbortSignal;
  /** Reset the idle timer (call on every received chunk). */
  touch(): void;
  /** Stop timers; call once the body is fully consumed. */
  done(): void;
}

/**
 * fetch with SSRF guard, header timeout and idle timeout. The returned `touch` must be called
 * as body chunks arrive; if no chunk arrives within `timeoutMs` the request is aborted.
 */
export async function providerFetch(url: string, init: RequestInit, options: HttpOptions): Promise<TimedResponse> {
  if (!options.allowPrivateNetwork) {
    try {
      assertSafePublicUrl(url);
    } catch (err) {
      throw new InferenceError('PROVIDER_ERROR', `${options.providerLabel}: ${(err as Error).message}`);
    }
  }
  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException('Provider timed out', 'TimeoutError'));
    }, options.timeoutMs);
  };
  const onCallerAbort = () => controller.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) throw new InferenceError('CANCELLED', 'Request cancelled');
    options.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const cleanup = () => {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onCallerAbort);
  };
  arm();
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      dispatcher: dispatcherFor(options.allowPrivateNetwork),
    });
    arm();
    return { response, signal: controller.signal, touch: arm, done: cleanup };
  } catch (err) {
    cleanup();
    throw toNetworkError(err, options.providerLabel, timedOut, options.signal);
  }
}

export function toNetworkError(err: unknown, label: string, timedOut: boolean, callerSignal?: AbortSignal): InferenceError {
  if (err instanceof InferenceError) return err;
  if (callerSignal?.aborted) return new InferenceError('CANCELLED', 'Request cancelled', { cause: err });
  if (timedOut) {
    return new InferenceError('PROVIDER_TIMEOUT', `${label} did not respond in time`, {
      retryable: true,
      providerFault: true,
      cause: err,
    });
  }
  if (isAbortError(err)) return new InferenceError('CANCELLED', 'Request cancelled', { cause: err });
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  if (cause?.code === 'EBLOCKED') {
    return new InferenceError('PROVIDER_ERROR', `${label}: ${cause.message}`, { cause: err });
  }
  const detail = cause?.code ?? cause?.message ?? (err as Error)?.message ?? 'network error';
  return new InferenceError('PROVIDER_ERROR', `${label} is unreachable (${detail})`, {
    retryable: true,
    providerFault: true,
    cause: err,
  });
}

/** Read a body as text with a size cap (error bodies, small JSON responses). */
export async function readTextCapped(response: Response, maxBytes = 64 * 1024): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    out += decoder.decode(value, { stream: true });
    if (total >= maxBytes) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return out + decoder.decode();
}

export async function readJsonCapped<T>(response: Response, maxBytes = 8 * 1024 * 1024): Promise<T> {
  const text = await readTextCapped(response, maxBytes);
  return JSON.parse(text) as T;
}

/** Extract a short human-readable message from a JSON or text error body. */
export function errorDetail(body: string): string {
  try {
    const json = JSON.parse(body) as Record<string, unknown>;
    const e = json.error;
    if (typeof e === 'string') return e.slice(0, 300);
    if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') {
      return ((e as { message: string }).message).slice(0, 300);
    }
    if (typeof json.message === 'string') return json.message.slice(0, 300);
  } catch {
    /* not JSON */
  }
  return body.trim().slice(0, 300);
}
