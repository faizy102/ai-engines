import { badRequest } from './errors';

/** Opaque cursors are base64url JSON so their shape can evolve without breaking clients. */
export function encodeCursor(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor<T extends Record<string, unknown>>(cursor: string | undefined): T | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as T;
  } catch {
    /* fall through */
  }
  throw badRequest('Invalid cursor');
}

/** Fetch `limit + 1` rows, then call this to split off the next-page marker. */
export function pageOf<T>(rows: T[], limit: number, cursorOf: (last: T) => Record<string, unknown>) {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data.at(-1);
  return { data, nextCursor: hasMore && last ? encodeCursor(cursorOf(last)) : null };
}
