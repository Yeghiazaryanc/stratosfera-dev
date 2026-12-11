import { z } from 'zod';

export const PAGINATION_DEFAULT_LIMIT = 20;
export const PAGINATION_MAX_LIMIT = 100;

/** Query-string schema for cursor pagination (`?cursor=...&limit=...`). */
export const CursorPaginationQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(PAGINATION_MAX_LIMIT).default(PAGINATION_DEFAULT_LIMIT),
});
export type CursorPaginationQuery = z.infer<typeof CursorPaginationQuerySchema>;

export function cursorPageSchema<TItem extends z.ZodType>(item: TItem) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

export interface CursorPage<TItem> {
  items: TItem[];
  nextCursor: string | null;
}
