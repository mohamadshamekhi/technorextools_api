import { InventoryService } from './inventory.service';
import type { ProductVariantRepository } from '../../catalog/repositories/product-variant.repository';

function make(paginateResult: { items: unknown[]; total: number } = { items: [], total: 0 }) {
  const paginate = jest.fn().mockResolvedValue(paginateResult);
  const variants = { paginate } as unknown as ProductVariantRepository;
  return { service: new InventoryService(variants, {} as never, {} as never), paginate };
}

describe('InventoryService.list', () => {
  it('filters by categoryId and brandId through the product relation', async () => {
    const { service, paginate } = make();
    await service.list({ skip: 0, take: 20, categoryId: 'c1', brandId: 'b1' });

    expect(paginate).toHaveBeenCalledWith(
      { AND: [{ product: { is: { categoryId: 'c1' } } }, { product: { is: { brandId: 'b1' } } }] },
      0,
      20,
    );
  });

  it('builds an empty where when no filter is given', async () => {
    const { service, paginate } = make();
    await service.list({ skip: 0, take: 20 });

    expect(paginate).toHaveBeenCalledWith({}, 0, 20);
  });

  it('lowStock filters in the query, not after paging', async () => {
    const { service, paginate } = make();
    await service.list({ skip: 0, take: 20, lowStock: true });

    expect(paginate).toHaveBeenCalledWith({ AND: [{ stockQty: { lte: 5 } }] }, 0, 20);
  });

  it('sorts by effective price (override ?? basePrice) and filters no-price variants', async () => {
    const findPriceKeys = jest.fn().mockResolvedValue([
      { id: 'v1', priceOverride: null, product: { basePrice: 800 } },
      { id: 'v2', priceOverride: 200, product: { basePrice: 999 } },
      { id: 'v3', priceOverride: 0, product: { basePrice: 999 } },
    ]);
    const findManyByIdsWithProduct = jest.fn().mockResolvedValue([]);
    const variants = {
      findPriceKeys,
      findManyByIdsWithProduct,
    } as unknown as ProductVariantRepository;
    const service = new InventoryService(variants, {} as never, {} as never);

    const sorted = await service.list({ skip: 0, take: 20, sort: 'price_asc' });
    expect(findManyByIdsWithProduct).toHaveBeenLastCalledWith(['v3', 'v2', 'v1']);
    expect(sorted.total).toBe(3);

    const empty = await service.list({ skip: 0, take: 20, noPrice: true });
    expect(findManyByIdsWithProduct).toHaveBeenLastCalledWith(['v3']);
    expect(empty.total).toBe(1);
  });
});

describe('InventoryService.updateVariant', () => {
  it('saves costPrice and logs it to the price history with the actor', async () => {
    const row = {
      id: 'v1',
      productId: 'p1',
      sku: 'S1',
      costPrice: 800,
      priceOverride: null,
      product: { title: 't', slug: 's', basePrice: 1000 },
      updatedAt: new Date(),
    };
    const variants = {
      findByIdWithProduct: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockResolvedValue({ ...row, costPrice: 900 }),
    } as unknown as ProductVariantRepository;
    const priceLog = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new InventoryService(variants, {} as never, priceLog as never);

    await service.updateVariant('v1', { costPrice: 900 }, 'u1');

    expect(variants.update).toHaveBeenCalledWith('v1', { costPrice: 900 });
    expect(priceLog.record).toHaveBeenCalledWith({ source: 'admin_inventory', actorId: 'u1' }, [
      {
        productId: 'p1',
        variantId: 'v1',
        sku: 'S1',
        field: 'costPrice',
        oldValue: 800,
        newValue: 900,
      },
    ]);
  });
});
