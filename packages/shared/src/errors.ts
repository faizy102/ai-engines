/**
 * Standardized error codes and their HTTP status. Every API error response has the shape
 * `{ "error": { "code", "message", "details"?, "requestId"? } }`.
 */
export const ERROR_HTTP_STATUS = {
  VALIDATION_ERROR: 400,
  BAD_REQUEST: 400,
  ORGANIZATION_REQUIRED: 400,
  CONTEXT_TOO_LONG: 400,
  UNSUPPORTED_LANGUAGE: 400,
  UNSUPPORTED_LANGUAGE_PAIR: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  TOKEN_EXPIRED: 401,
  FORBIDDEN: 403,
  SIGNUP_DISABLED: 403,
  EXTERNAL_PROVIDER_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  MODEL_NOT_FOUND: 404,
  CONFLICT: 409,
  GENERATION_IN_PROGRESS: 409,
  LICENSE_REVIEW_REQUIRED: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNPROCESSABLE: 422,
  RATE_LIMITED: 429,
  CANCELLED: 499,
  INTERNAL_ERROR: 500,
  PROVIDER_ERROR: 502,
  SERVICE_UNAVAILABLE: 503,
  MODEL_UNAVAILABLE: 503,
  TRANSLATION_SERVICE_UNAVAILABLE: 503,
  QUEUE_FULL: 503,
  QUEUE_TIMEOUT: 503,
  PROVIDER_TIMEOUT: 504,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as { error: unknown }).error === 'object' &&
    (value as { error: { code?: unknown } }).error !== null &&
    typeof (value as { error: { code?: unknown } }).error.code === 'string'
  );
}
