/** Admin list sort by price — `price_asc` / `price_desc` (absent = the list's default order). */
export const PRICE_SORTS = ['price_asc', 'price_desc'] as const;
export type PriceSort = (typeof PRICE_SORTS)[number];

/**
 * Orders `{ id, price }` rows for an admin list sorted/filtered by price in memory, then
 * slices one page. `noPrice` keeps only rows whose price is ≤ 0. Ties (and the
 * `noPrice`-only case) fall back to id desc — ObjectIds grow with creation time, so newest first.
 */
export function rankByPrice(
  rows: Array<{ id: string; price: number }>,
  opts: { sort?: PriceSort; noPrice?: boolean; skip: number; take: number },
): { ids: string[]; total: number } {
  const kept = opts.noPrice ? rows.filter((r) => r.price <= 0) : [...rows];
  const dir = opts.sort === 'price_desc' ? -1 : 1;
  kept.sort((a, b) => {
    if (opts.sort && a.price !== b.price) return (a.price - b.price) * dir;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
  return {
    ids: kept.slice(opts.skip, opts.skip + opts.take).map((r) => r.id),
    total: kept.length,
  };
}

/** Restore `ids` order on rows fetched with `id: { in: ids }`. */
export function inIdOrder<T extends { id: string }>(ids: string[], rows: T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is T => r !== undefined);
}
