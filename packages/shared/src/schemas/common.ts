import { z } from 'zod';

export const idSchema = z.uuid();
export const idParams = z.object({ id: z.uuid() });

/** Timestamps cross the wire as ISO-8601 strings. */
export const isoDateTime = z.string().describe('ISO-8601 timestamp');

export const paginationQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuery>;

export function paginated<T extends z.ZodType>(item: T) {
  return z.object({
    data: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

export interface Paginated<T> {
  data: T[];
  nextCursor: string | null;
}

/** Query-string boolean: accepts "true"/"false"/"1"/"0". */
export const queryBoolean = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

export const okResponse = z.object({ ok: z.literal(true) });

export const actorRef = z.object({ id: z.uuid(), name: z.string() });
