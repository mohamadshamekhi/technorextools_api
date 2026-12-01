import type { PriceLogService } from './price-log.service';
import type { ProductRepository } from './repositories/product.repository';
import type { ProductVariantRepository } from './repositories/product-variant.repository';
import { ProductPriceSyncService } from './product-price-sync.service';

function make(variants: Array<{ id: string; priceOverride: number | null }>, basePrice = 1000) {
  const products = {
    findById: jest.fn().mockResolvedValue({ id: 'p1', basePrice }),
    update: jest.fn().mockResolvedValue({}),
  };
  const variantRepo = {
    findManyByProductId: jest.fn().mockResolvedValue(variants),
    update: jest.fn().mockResolvedValue({}),
  };
  const priceLog = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ProductPriceSyncService(
    products as unknown as ProductRepository,
    variantRepo as unknown as ProductVariantRepository,
    priceLog as unknown as PriceLogService,
  );
  return { service, products, variantRepo, priceLog };
}

const ctx = { source: 'admin_inventory' as const, actorId: 'u1' };

describe('ProductPriceSyncService', () => {
  it('copies the only variant price onto basePrice', async () => {
    const { service, products } = make([{ id: 'v1', priceOverride: 1500 }]);
    await service.syncBasePriceFromVariant('p1', ctx);
    expect(products.update).toHaveBeenCalledWith('p1', { basePrice: 1500 });
  });

  it('logs the synced basePrice as an auto change under the caller context', async () => {
    const { service, priceLog } = make([{ id: 'v1', priceOverride: 1500 }]);
    await service.syncBasePriceFromVariant('p1', ctx);
    expect(priceLog.record).toHaveBeenCalledWith(
      ctx,
      [{ productId: 'p1', field: 'basePrice', oldValue: 1000, newValue: 1500 }],
      true,
    );
  });

  it('leaves multi-variant products alone', async () => {
    const { service, products } = make([
      { id: 'v1', priceOverride: 1500 },
      { id: 'v2', priceOverride: 900 },
    ]);
    await service.syncBasePriceFromVariant('p1', ctx);
    expect(products.update).not.toHaveBeenCalled();
  });

  it('skips when the price already matches or the variant has no override', async () => {
    const a = make([{ id: 'v1', priceOverride: 1000 }]);
    await a.service.syncBasePriceFromVariant('p1', ctx);
    const b = make([{ id: 'v1', priceOverride: null }]);
    await b.service.syncBasePriceFromVariant('p1', ctx);
    expect(a.products.update).not.toHaveBeenCalled();
    expect(b.products.update).not.toHaveBeenCalled();
  });

  it('pushes a new basePrice onto the only variant override', async () => {
    const { service, variantRepo } = make([{ id: 'v1', priceOverride: 1500 }]);
    await service.syncVariantFromBasePrice('p1', 2000, ctx);
    expect(variantRepo.update).toHaveBeenCalledWith('v1', { priceOverride: 2000 });
  });
});
