import type { ErrorCode } from '@xy/shared';

export interface InferenceErrorOptions {
  /** True when another model/provider might succeed (connection failure, 5xx, model missing). */
  retryable?: boolean;
  /** True when the failure reflects provider health (counts toward marking it down). */
  providerFault?: boolean;
  status?: number;
  cause?: unknown;
}

export class InferenceError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly providerFault: boolean;
  readonly status: number | undefined;

  constructor(code: ErrorCode, message: string, options: InferenceErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = 'InferenceError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.providerFault = options.providerFault ?? false;
    this.status = options.status;
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || (err as { code?: string }).code === 'ABORT_ERR' || err.name === 'TimeoutError')
  );
}

/** Map an upstream HTTP status to a platform error. */
export function errorFromStatus(status: number, detail: string, provider: string): InferenceError {
  const msg = `${provider} returned ${status}${detail ? `: ${detail}` : ''}`;
  if (status === 401 || status === 403) {
    return new InferenceError('PROVIDER_ERROR', `${provider} rejected the credentials (${status})`, {
      status,
      retryable: true,
      providerFault: true,
    });
  }
  if (status === 404) {
    return new InferenceError('MODEL_UNAVAILABLE', msg, { status, retryable: true });
  }
  if (status === 408 || status === 504) {
    return new InferenceError('PROVIDER_TIMEOUT', msg, { status, retryable: true, providerFault: true });
  }
  if (status === 429) {
    return new InferenceError('PROVIDER_ERROR', msg, { status, retryable: true });
  }
  if (status === 400 || status === 413 || status === 422) {
    const tooLong = /context|too long|maximum.*tokens|num_ctx/i.test(detail);
    return new InferenceError(tooLong ? 'CONTEXT_TOO_LONG' : 'PROVIDER_ERROR', msg, { status });
  }
  return new InferenceError('PROVIDER_ERROR', msg, { status, retryable: status >= 500, providerFault: status >= 500 });
}
