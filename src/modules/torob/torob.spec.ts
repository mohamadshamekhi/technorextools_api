import { generateKeyPairSync, sign } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import type { ProductRepository } from '../catalog/repositories/product.repository';
import type { MediaRepository } from '../media/repositories/media.repository';
import { verifyTorobToken } from './torob-token';
import { parseTorobRequest } from './torob.schemas';
import { TorobService } from './torob.service';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(payload: object, header: object = { alg: 'EdDSA', typ: 'JWT', v: 1 }) {
  const data = `${b64(header)}.${b64(payload)}`;
  return `${data}.${sign(null, Buffer.from(data), privateKey).toString('base64url')}`;
}
const NOW = 1_800_000_000;
const opts = { key: publicKey, audience: 'api.shop.ir', nowSec: NOW };

describe('verifyTorobToken', () => {
  it('accepts a valid token', () => {
    const t = jwt({ aud: 'api.shop.ir', exp: NOW + 60, nbf: NOW - 60 });
    expect(verifyTorobToken(t, opts)).toEqual({ ok: true });
  });

  it.each([
    ['wrong audience', jwt({ aud: 'other.ir', exp: NOW + 60 }), 'audience mismatch'],
    ['expired', jwt({ aud: 'api.shop.ir', exp: NOW - 120 }), 'expired'],
    ['not yet valid', jwt({ aud: 'api.shop.ir', exp: NOW + 600, nbf: NOW + 300 }), 'not yet valid'],
    ['no exp', jwt({ aud: 'api.shop.ir' }), 'exp missing'],
    ['wrong alg', jwt({ aud: 'api.shop.ir', exp: NOW + 60 }, { alg: 'HS256' }), 'unsupported alg'],
    ['garbage', 'abc', 'malformed token'],
  ])('rejects %s', (_name, token, reason) => {
    expect(verifyTorobToken(token, opts)).toEqual({ ok: false, reason });
  });

  it('accepts a JWT wrapped once more in base64 (token guide wording)', () => {
    const t = jwt({ aud: 'api.shop.ir', exp: NOW + 60 });
    expect(verifyTorobToken(Buffer.from(t).toString('base64'), opts)).toEqual({ ok: true });
  });

  it('rejects a tampered payload', () => {
    const [h, , s] = jwt({ aud: 'api.shop.ir', exp: NOW + 60 }).split('.');
    const forged = `${h}.${b64({ aud: 'api.shop.ir', exp: NOW + 9999 })}.${s}`;
    expect(verifyTorobToken(forged, opts)).toEqual({ ok: false, reason: 'bad signature' });
  });
});

describe('parseTorobRequest', () => {
  it.each([
    [
      { page: 1, sort: 'date_added_desc' },
      { mode: 'page', page: 1, sort: 'date_added_desc' },
    ],
    [{ sort: 'product_id_desc' }, { mode: 'cursor', cursor: null }],
    [
      { sort: 'product_id_desc', cursor: '6af82ac1890884241dfee34e' },
      { mode: 'cursor', cursor: '6af82ac1890884241dfee34e' },
    ],
    [
      { page_urls: ['https://x.ir/products/a'] },
      { mode: 'urls', urls: ['https://x.ir/products/a'] },
    ],
    [{ page_uniques: ['abc'] }, { mode: 'uniques', uniques: ['abc'] }],
  ])('parses %j', (body, request) => {
    expect(parseTorobRequest(body)).toEqual({ ok: true, request });
  });

  it.each([
    [{}, 'request body is empty'],
    [null, 'request body is empty'],
    [{ page: 1 }, 'sort parameter is not provided'],
    [{ sort: 'date_added_desc' }, 'page parameter is not provided'],
    [{ page: 0, sort: 'date_added_desc' }, 'page parameter is invalid'],
    [{ page: 1, sort: 'price' }, 'sort parameter is invalid'],
    [{ page_urls: [] }, 'page_urls is invalid'],
    [{ cursor: 'x', sort: 'date_added_desc' }, 'cursor requires sort=product_id_desc'],
    [
      { cursor: '6af82ac1890884241dfee34e', sort: 'product_id_desc', page: 2 },
      'page, limit and size are not allowed with cursor',
    ],
  ])('rejects %j', (body, error) => {
    expect(parseTorobRequest(body)).toEqual({ ok: false, error });
  });
});

const t0 = new Date('2026-11-01T10:00:00Z');
const t1 = new Date('2026-11-05T10:00:00Z');
function row(
  id: string,
  variants: Array<{ id: string; stockQty: number; priceOverride: number | null }>,
) {
  return {
    id,
    slug: `دریل-${id}`,
    title: `دریل ${id}`,
    shortDesc: null,
    basePrice: 1_000_000,
    createdAt: t0,
    updatedAt: t0,
    brand: { id: 'b', title: 'رونیکس', slug: 'ronix' },
    category: { id: 'c', title: 'دریل', slug: 'drill' },
    attributeValues: [{ value: '750', attribute: { title: 'توان', unit: 'وات' } }],
    variants: variants.map((v) => ({ ...v, updatedAt: t1 })),
  };
}

function makeService(
  rows: unknown[],
  total = rows.length,
  audience: string | null = 'api.shop.ir',
) {
  const products = {
    findForTorob: jest.fn().mockResolvedValue(rows),
    countWhere: jest.fn().mockResolvedValue(total),
  };
  const media = {
    findByOwners: jest.fn((type: string) =>
      Promise.resolve(
        type === 'PRODUCT'
          ? [
              { ownerId: 'p1', purpose: 'GALLERY', url: 'https://cdn/b.webp', isMain: false },
              { ownerId: 'p1', purpose: 'GALLERY', url: 'https://cdn/a.webp', isMain: true },
              { ownerId: 'p1', purpose: 'DATASHEET', url: 'https://cdn/d.pdf', isMain: false },
            ]
          : [],
      ),
    ),
  };
  const env: Record<string, unknown> = {
    STOREFRONT_URL: 'https://shop.ir',
    TOROB_API_AUDIENCE: audience ?? undefined,
  };
  const config = { get: (k: string) => env[k] } as unknown as ConfigService<Env, true>;
  const service = new TorobService(
    products as unknown as ProductRepository,
    media as unknown as MediaRepository,
    config,
  );
  return { service, products };
}

describe('TorobService', () => {
  it('maps a product: cheapest in-stock price, main image first, spec, absolute url', async () => {
    const { service } = makeService([
      row('p1', [
        { id: 'v1', stockQty: 1, priceOverride: 500_000 },
        { id: 'v2', stockQty: 3, priceOverride: 900_000 },
        { id: 'v3', stockQty: 2, priceOverride: null },
      ]),
    ]);
    const res = await service.list({ mode: 'page', page: 1, sort: 'date_added_desc' });
    expect(res).toMatchObject({
      api_version: 'torob_api_v3',
      current_page: 1,
      total: 1,
      max_pages: 1,
    });
    expect(res.products[0]).toEqual({
      page_unique: 'p1',
      page_url: `https://shop.ir/products/${encodeURIComponent('دریل-p1')}`,
      product_group_id: 'p1',
      title: 'دریل p1',
      subtitle: 'رونیکس',
      current_price: 900_000,
      availability: true,
      category_name: 'دریل',
      image_links: ['https://cdn/a.webp', 'https://cdn/b.webp'],
      spec: { برند: 'رونیکس', توان: '750 وات' },
      date_added: t0.toISOString(),
      date_updated: t1.toISOString(),
    });
  });

  it('call-to-order only (stock 1) → availability false and price 0', async () => {
    const { service } = makeService([row('p2', [{ id: 'v1', stockQty: 1, priceOverride: 1 }])]);
    const res = await service.list({ mode: 'uniques', uniques: ['a'.repeat(24)] });
    expect(res.products[0]).toMatchObject({ availability: false, current_price: 0 });
  });

  it('page mode skips by 100 and counts pages', async () => {
    const { service, products } = makeService([], 250);
    const res = await service.list({ mode: 'page', page: 3, sort: 'date_updated_desc' });
    expect(products.findForTorob).toHaveBeenCalledWith(
      { isActive: true, deletedAt: null },
      { updatedAt: 'desc' },
      200,
      100,
    );
    expect(res).toMatchObject({ total: 250, max_pages: 3, current_page: 3 });
  });

  it('cursor mode returns next_cursor only when more rows exist', async () => {
    const rows = Array.from({ length: 101 }, (_, i) => row(`id${i}`, []));
    const { service, products } = makeService(rows);
    const res = await service.list({ mode: 'cursor', cursor: '6af82ac1890884241dfee34e' });
    expect(products.findForTorob).toHaveBeenCalledWith(
      { isActive: true, deletedAt: null, id: { lt: '6af82ac1890884241dfee34e' } },
      { id: 'desc' },
      0,
      101,
    );
    expect(res.products).toHaveLength(100);
    expect(res.next_cursor).toBe('id99');
    expect(res.total).toBeNull();
  });

  it('resolves page_urls to slugs; unknown paths are ignored', async () => {
    const { service, products } = makeService([]);
    const res = await service.list({
      mode: 'urls',
      urls: [`https://shop.ir/products/${encodeURIComponent('دریل-x')}/`, 'https://shop.ir/blog/a'],
    });
    expect(products.findForTorob).toHaveBeenCalledWith(
      { isActive: true, deletedAt: null, slug: { in: ['دریل-x'] } },
      { id: 'desc' },
      0,
      100,
    );
    expect(res).toMatchObject({ total: 0, max_pages: 1, products: [] });
  });

  it('authenticate: 503 when unconfigured, 401 without/with a bad token', () => {
    expect(makeService([], 0, null).service.authenticate('x')).toMatchObject({ status: 503 });
    const { service } = makeService([]);
    expect(service.authenticate(undefined)).toMatchObject({ ok: false, status: 401 });
    // signed by our test key, not Torob's
    expect(service.authenticate(jwt({ aud: 'api.shop.ir', exp: NOW + 60 }), NOW)).toMatchObject({
      ok: false,
      status: 401,
    });
  });
});
