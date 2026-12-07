import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Media, Prisma } from '@prisma/client';
import type { Env } from '../../config/env.schema';
import {
  ProductRepository,
  type TorobProductRow,
} from '../catalog/repositories/product.repository';
import { MediaRepository } from '../media/repositories/media.repository';
import { torobPublicKey, verifyTorobToken } from './torob-token';
import type { TorobRequest, TorobSort } from './torob.schemas';

export const TOROB_PAGE_SIZE = 100;
/** Stock ≤ 1 is «تماس بگیرید» on the storefront (crawler writes 1 for it) — not buyable online. */
const CALL_TO_ORDER_MAX_QTY = 1;

/** One product in Torob's feed — `product_api_v3.md` §2.4. */
export interface TorobProduct {
  page_unique: string;
  page_url: string;
  product_group_id: string;
  title: string;
  subtitle?: string;
  current_price: number;
  availability: boolean;
  category_name?: string;
  image_links: string[];
  short_desc?: string;
  spec: Record<string, string>;
  date_added: string;
  date_updated: string;
}

export interface TorobResult {
  api_version: 'torob_api_v3';
  current_page?: number;
  total: number | null;
  max_pages: number | null;
  next_cursor: string | null;
  products: TorobProduct[];
}

export type TorobAuth = { ok: true } | { ok: false; status: 401 | 503; error: string };

const LIVE: Prisma.ProductWhereInput = { isActive: true, deletedAt: null };

const ORDER: Record<TorobSort, Prisma.ProductOrderByWithRelationInput> = {
  date_added_desc: { createdAt: 'desc' },
  date_updated_desc: { updatedAt: 'desc' },
  product_id_desc: { id: 'desc' },
};

const clip = (v: string | null | undefined, max: number): string | undefined => {
  const t = v?.trim();
  return t ? t.slice(0, max) : undefined;
};

/**
 * Torob product sync (Torob-Sync product API v3). One feed item per product —
 * `page_unique` = product id, `page_url` = its storefront page. Price is the
 * cheapest buyable (stock > 1) active variant's effective price (`priceOverride ?? basePrice`);
 * no such variant → `availability: false`, `current_price: 0` (spec §2.4).
 */
@Injectable()
export class TorobService {
  private readonly logger = new Logger('Torob');
  private readonly key = torobPublicKey();

  constructor(
    private readonly products: ProductRepository,
    private readonly media: MediaRepository,
    private readonly config: ConfigService<Env, true>,
  ) {}

  authenticate(token: string | undefined, nowSec = Math.floor(Date.now() / 1000)): TorobAuth {
    const audience = this.config.get('TOROB_API_AUDIENCE', { infer: true });
    if (!audience) return { ok: false, status: 503, error: 'torob integration is not configured' };
    if (!token) return { ok: false, status: 401, error: 'X-Torob-Token header is missing' };
    const check = verifyTorobToken(token, { key: this.key, audience, nowSec });
    if (!check.ok) {
      this.logger.warn(`rejected torob token: ${check.reason}`);
      return { ok: false, status: 401, error: 'invalid token' };
    }
    return { ok: true };
  }

  async list(req: TorobRequest): Promise<TorobResult> {
    switch (req.mode) {
      case 'urls': {
        const slugs = req.urls.map((u) => this.slugFromUrl(u)).filter((s): s is string => !!s);
        return this.single(slugs.length ? { ...LIVE, slug: { in: slugs } } : null);
      }
      case 'uniques': {
        const ids = req.uniques.filter((u) => /^[a-f0-9]{24}$/i.test(u));
        return this.single(ids.length ? { ...LIVE, id: { in: ids } } : null);
      }
      case 'page': {
        const total = await this.products.countWhere(LIVE);
        const rows = await this.products.findForTorob(
          LIVE,
          ORDER[req.sort],
          (req.page - 1) * TOROB_PAGE_SIZE,
          TOROB_PAGE_SIZE,
        );
        return {
          api_version: 'torob_api_v3',
          current_page: req.page,
          total,
          max_pages: Math.max(1, Math.ceil(total / TOROB_PAGE_SIZE)),
          next_cursor: null,
          products: await this.toProducts(rows),
        };
      }
      case 'cursor': {
        const where = req.cursor ? { ...LIVE, id: { lt: req.cursor } } : LIVE;
        // one extra row tells whether another page exists
        const rows = await this.products.findForTorob(
          where,
          ORDER.product_id_desc,
          0,
          TOROB_PAGE_SIZE + 1,
        );
        const page = rows.slice(0, TOROB_PAGE_SIZE);
        return {
          api_version: 'torob_api_v3',
          total: null,
          max_pages: null,
          next_cursor: rows.length > TOROB_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
          products: await this.toProducts(page),
        };
      }
    }
  }

  /** `page_urls` / `page_uniques` lookups — removed/hidden products are simply absent. */
  private async single(where: Prisma.ProductWhereInput | null): Promise<TorobResult> {
    const rows = where
      ? await this.products.findForTorob(where, ORDER.product_id_desc, 0, TOROB_PAGE_SIZE)
      : [];
    return {
      api_version: 'torob_api_v3',
      current_page: 1,
      total: rows.length,
      max_pages: 1,
      next_cursor: null,
      products: await this.toProducts(rows),
    };
  }

  /** `…/products/<slug>[/]` → slug; any other path → null. */
  private slugFromUrl(raw: string): string | null {
    try {
      const match = /\/products\/([^/]+)\/?$/.exec(new URL(raw).pathname);
      return match?.[1] ? decodeURIComponent(match[1]) : null;
    } catch {
      return null;
    }
  }

  private productUrl(slug: string): string {
    const base = this.config.get('STOREFRONT_URL', { infer: true });
    return `${base}/products/${encodeURIComponent(slug)}`;
  }

  private async toProducts(rows: TorobProductRow[]): Promise<TorobProduct[]> {
    if (rows.length === 0) return [];
    const [productMedia, variantMedia] = await Promise.all([
      this.media.findByOwners(
        'PRODUCT',
        rows.map((r) => r.id),
      ),
      this.media.findByOwners(
        'PRODUCT_VARIANT',
        rows.flatMap((r) => r.variants.map((v) => v.id)),
      ),
    ]);
    const byOwner = new Map<string, Media[]>();
    for (const m of [...productMedia, ...variantMedia]) {
      if (!m.ownerId) continue;
      byOwner.set(m.ownerId, [...(byOwner.get(m.ownerId) ?? []), m]);
    }
    return rows.map((row) =>
      this.toProduct(row, [
        ...(byOwner.get(row.id) ?? []),
        ...row.variants.flatMap((v) => byOwner.get(v.id) ?? []),
      ]),
    );
  }

  private toProduct(row: TorobProductRow, media: Media[]): TorobProduct {
    const buyable = row.variants
      .filter((v) => v.stockQty > CALL_TO_ORDER_MAX_QTY)
      .map((v) => v.priceOverride ?? row.basePrice)
      .filter((p) => p > 0);
    const availability = buyable.length > 0;

    // main image first (product's own gallery before variant galleries), no duplicates
    const gallery = media.filter((m) => m.purpose === 'GALLERY' && /^https?:\/\//.test(m.url));
    const ordered = [...gallery.filter((m) => m.isMain), ...gallery.filter((m) => !m.isMain)];
    const imageLinks = [...new Set(ordered.map((m) => m.url))].filter((u) => u.length <= 1000);

    const spec: Record<string, string> = {};
    if (row.brand) spec['برند'] = row.brand.title;
    for (const av of row.attributeValues) {
      const value = av.value.trim();
      if (!value) continue;
      spec[av.attribute.title] = av.attribute.unit ? `${value} ${av.attribute.unit}` : value;
    }

    const updatedAt = Math.max(
      row.updatedAt.getTime(),
      ...row.variants.map((v) => v.updatedAt.getTime()),
    );
    const product: TorobProduct = {
      page_unique: row.id,
      page_url: this.productUrl(row.slug),
      product_group_id: row.id,
      title: row.title.slice(0, 500),
      current_price: availability ? Math.min(...buyable) : 0,
      availability,
      image_links: imageLinks,
      spec,
      date_added: row.createdAt.toISOString(),
      date_updated: new Date(updatedAt).toISOString(),
    };
    const subtitle = clip(row.brand?.title, 500);
    const category = clip(row.category.title, 200);
    const shortDesc = clip(row.shortDesc, 500);
    if (subtitle) product.subtitle = subtitle;
    if (category) product.category_name = category;
    if (shortDesc) product.short_desc = shortDesc;
    return product;
  }
}
