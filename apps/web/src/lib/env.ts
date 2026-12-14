/**
 * Browser-facing API origin. Empty string = same origin (production behind Nginx, which routes
 * /v1 to the API). In development the API runs on its own port.
 */
const raw = process.env.NEXT_PUBLIC_API_URL;
export const API_URL: string = (raw ?? (process.env.NODE_ENV === 'development' ? 'http://localhost:4000' : '')).replace(
  /\/+$/,
  '',
);
