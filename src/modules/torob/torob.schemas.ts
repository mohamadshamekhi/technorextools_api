import { z } from 'zod';

/** Torob product API v3 request body — Torob-Sync `product_api_v3.md` §2.2. */
export const TOROB_SORTS = ['date_added_desc', 'date_updated_desc', 'product_id_desc'] as const;
export type TorobSort = (typeof TOROB_SORTS)[number];

const sortSchema = z.enum(TOROB_SORTS);
const listOf = z.array(z.string().min(1).max(1500)).min(1).max(100);
const objectId = /^[a-f0-9]{24}$/i;

export type TorobRequest =
  | { mode: 'urls'; urls: string[] }
  | { mode: 'uniques'; uniques: string[] }
  | { mode: 'page'; page: number; sort: TorobSort }
  | { mode: 'cursor'; cursor: string | null };

export type TorobParse = { ok: true; request: TorobRequest } | { ok: false; error: string };

const fail = (error: string): TorobParse => ({ ok: false, error });

/**
 * Picks exactly one of the four request shapes. The spec forbids defaults: an
 * empty or ambiguous body is a 400 with `{ error }`, never a silent page 1.
 */
export function parseTorobRequest(body: unknown): TorobParse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail('request body is empty');
  }
  const b = body as Record<string, unknown>;
  if (Object.keys(b).length === 0) return fail('request body is empty');

  if (b.page_urls !== undefined) {
    const r = listOf.safeParse(b.page_urls);
    return r.success
      ? { ok: true, request: { mode: 'urls', urls: r.data } }
      : fail('page_urls is invalid');
  }
  if (b.page_uniques !== undefined) {
    const r = listOf.safeParse(b.page_uniques);
    return r.success
      ? { ok: true, request: { mode: 'uniques', uniques: r.data } }
      : fail('page_uniques is invalid');
  }

  if (b.sort === undefined) return fail('sort parameter is not provided');
  const sort = sortSchema.safeParse(b.sort);
  if (!sort.success) return fail('sort parameter is invalid');

  if (b.cursor !== undefined) {
    if (sort.data !== 'product_id_desc') return fail('cursor requires sort=product_id_desc');
    if (b.page !== undefined || b.limit !== undefined || b.size !== undefined) {
      return fail('page, limit and size are not allowed with cursor');
    }
    if (typeof b.cursor !== 'string' || !objectId.test(b.cursor)) {
      return fail('cursor is invalid');
    }
    return { ok: true, request: { mode: 'cursor', cursor: b.cursor } };
  }

  if (b.page === undefined) {
    // `{ sort: product_id_desc }` alone is the first cursor-pagination request.
    return sort.data === 'product_id_desc'
      ? { ok: true, request: { mode: 'cursor', cursor: null } }
      : fail('page parameter is not provided');
  }
  const page = z.number().int().min(1).safeParse(b.page);
  if (!page.success) return fail('page parameter is invalid');
  return { ok: true, request: { mode: 'page', page: page.data, sort: sort.data } };
}
