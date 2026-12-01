import { Injectable } from '@nestjs/common';
import { PriceLogService, type PriceChangeContext } from './price-log.service';
import { ProductRepository } from './repositories/product.repository';
import { ProductVariantRepository } from './repositories/product-variant.repository';

/**
 * Invariant: a product with exactly one variant always has `basePrice` equal to that
 * variant's effective price. Whichever side is written (variant `priceOverride` from
 * inventory / product page / crawler, or product `basePrice`), the other follows.
 * Multi-variant products are left alone — their `basePrice` is the fallback price.
 * Every write it makes is logged as `auto` under the caller's context.
 */
@Injectable()
export class ProductPriceSyncService {
  constructor(
    private readonly products: ProductRepository,
    private readonly variants: ProductVariantRepository,
    private readonly priceLog: PriceLogService,
  ) {}

  /** Call after a variant's `priceOverride` changes (or a variant is created). */
  async syncBasePriceFromVariant(productId: string, ctx: PriceChangeContext): Promise<void> {
    const variants = await this.variants.findManyByProductId(productId);
    const only = variants.length === 1 ? variants[0] : undefined;
    if (!only || only.priceOverride === null) return;
    const product = await this.products.findById(productId);
    if (product && product.basePrice !== only.priceOverride) {
      await this.products.update(productId, { basePrice: only.priceOverride });
      await this.priceLog.record(
        ctx,
        [
          {
            productId,
            field: 'basePrice',
            oldValue: product.basePrice,
            newValue: only.priceOverride,
          },
        ],
        true,
      );
    }
  }

  /** Call after a product's `basePrice` changes. */
  async syncVariantFromBasePrice(
    productId: string,
    basePrice: number,
    ctx: PriceChangeContext,
  ): Promise<void> {
    const variants = await this.variants.findManyByProductId(productId);
    const only = variants.length === 1 ? variants[0] : undefined;
    if (!only || only.priceOverride === null || only.priceOverride === basePrice) return;
    await this.variants.update(only.id, { priceOverride: basePrice });
    await this.priceLog.record(
      ctx,
      [
        {
          productId,
          variantId: only.id,
          sku: only.sku,
          field: 'priceOverride',
          oldValue: only.priceOverride,
          newValue: basePrice,
        },
      ],
      true,
    );
  }
}
