import type { Page } from '@core-field/shared-types';

export const DEFAULT_PAGE_SIZE = 25;

export interface PageRequest {
  limit?: number;
  cursor?: string;
}

/** One row past the page is fetched to learn whether another page exists. */
export function pageBounds(request: PageRequest) {
  const limit = request.limit ?? DEFAULT_PAGE_SIZE;
  const offset = request.cursor ? Number(request.cursor) : 0;
  return { limit, offset, fetch: limit + 1 };
}

export function toPage<T>(rows: T[], request: PageRequest): Page<T> {
  const { limit, offset } = pageBounds(request);
  return {
    items: rows.slice(0, limit),
    nextCursor: rows.length > limit ? String(offset + limit) : null,
  };
}

/** A search term used inside ILIKE, with its wildcards taken literally. */
export const contains = (term: string) => `%${term.replace(/[\\%_]/g, '\\$&')}%`;
