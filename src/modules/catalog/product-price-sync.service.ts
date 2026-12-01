import { Injectable } from '@nestjs/common';
import { ProductRepository } from './repositories/product.repository';
import { ProductVariantRepository } from './repositories/product-variant.repository';

/**
 * Invariant: a product with exactly one variant always has `basePrice` equal to that
 * variant's effective price. Whichever side is written (variant `priceOverride` from
 * inventory / product page / crawler, or product `basePrice`), the other follows.
 * Multi-variant products are left alone — their `basePrice` is the fallback price.
 */
@Injectable()
export class ProductPriceSyncService {
  constructor(
    private readonly products: ProductRepository,
    private readonly variants: ProductVariantRepository,
  ) {}

  /** Call after a variant's `priceOverride` changes (or a variant is created). */
  async syncBasePriceFromVariant(productId: string): Promise<void> {
    const variants = await this.variants.findManyByProductId(productId);
    const only = variants.length === 1 ? variants[0] : undefined;
    if (!only || only.priceOverride === null) return;
    const product = await this.products.findById(productId);
    if (product && product.basePrice !== only.priceOverride) {
      await this.products.update(productId, { basePrice: only.priceOverride });
    }
  }

  /** Call after a product's `basePrice` changes. */
  async syncVariantFromBasePrice(productId: string, basePrice: number): Promise<void> {
    const variants = await this.variants.findManyByProductId(productId);
    const only = variants.length === 1 ? variants[0] : undefined;
    if (!only || only.priceOverride === null || only.priceOverride === basePrice) return;
    await this.variants.update(only.id, { priceOverride: basePrice });
  }
}
