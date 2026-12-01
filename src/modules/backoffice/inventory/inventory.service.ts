import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ProductVariantRepository } from '../../catalog/repositories/product-variant.repository';
import { ProductPriceSyncService } from '../../catalog/product-price-sync.service';
import { PriceLogService } from '../../catalog/price-log.service';
import type {
  ListVariantsQuery,
  ReplacePriceTiersInput,
  UpdateInventoryVariantInput,
} from './inventory.schemas';

export interface InventoryVariantView {
  id: string;
  productId: string;
  productTitle: string;
  productSlug: string;
  productBasePrice: number;
  sku: string;
  colorName: string | null;
  stockQty: number;
  priceOverride: number | null;
  /** Purchase cost per unit (Toman) — admin-only, feeds accounting COGS. */
  costPrice: number | null;
  weightGrams: number | null;
  isActive: boolean;
  priceTiers: Array<{ minQty: number; unitPrice: number }>;
  updatedAt: string;
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly variants: ProductVariantRepository,
    private readonly priceSync: ProductPriceSyncService,
    private readonly priceLog: PriceLogService,
  ) {}

  async list(
    query: ListVariantsQuery,
  ): Promise<{ items: InventoryVariantView[]; total: number; skip: number; take: number }> {
    const and: Prisma.ProductVariantWhereInput[] = [];
    if (query.productId) and.push({ productId: query.productId });
    if (query.categoryId) and.push({ product: { is: { categoryId: query.categoryId } } });
    if (query.brandId) and.push({ product: { is: { brandId: query.brandId } } });
    if (query.search) {
      const contains = { contains: query.search, mode: 'insensitive' as const };
      and.push({ OR: [{ sku: contains }, { product: { is: { title: contains } } }] });
    }
    const { items, total } = await this.variants.paginate(
      and.length ? { AND: and } : {},
      query.skip,
      query.take,
    );
    const views = items.map(toView);
    return {
      items: query.lowStock ? views.filter((v) => v.stockQty <= 5) : views,
      total,
      skip: query.skip,
      take: query.take,
    };
  }

  async updateVariant(
    id: string,
    input: UpdateInventoryVariantInput,
    actorId: string | null = null,
  ): Promise<InventoryVariantView> {
    const variant = await this.variants.findByIdWithProduct(id);
    if (!variant) {
      throw new NotFoundException('واریانت یافت نشد');
    }
    const { priceOverride, weightGrams, costPrice, ...rest } = input;
    const updated = await this.variants.update(id, {
      ...rest,
      ...(costPrice !== undefined ? { costPrice: costPrice ?? null } : {}),
      ...(priceOverride !== undefined ? { priceOverride: priceOverride ?? null } : {}),
      ...(weightGrams !== undefined ? { weightGrams: weightGrams ?? null } : {}),
    });
    if (costPrice !== undefined) {
      await this.priceLog.record({ source: 'admin_inventory', actorId }, [
        {
          productId: variant.productId,
          variantId: id,
          sku: variant.sku,
          field: 'costPrice',
          oldValue: variant.costPrice,
          newValue: costPrice ?? null,
        },
      ]);
    }
    if (priceOverride !== undefined) {
      const ctx = { source: 'admin_inventory' as const, actorId };
      await this.priceLog.record(ctx, [
        {
          productId: variant.productId,
          variantId: id,
          sku: variant.sku,
          field: 'priceOverride',
          oldValue: variant.priceOverride,
          newValue: priceOverride ?? null,
        },
      ]);
      await this.priceSync.syncBasePriceFromVariant(variant.productId, ctx);
      const fresh = await this.variants.findByIdWithProduct(id);
      if (fresh) return toView(fresh);
    }
    return toView({ ...variant, ...updated });
  }

  async replacePriceTiers(
    id: string,
    input: ReplacePriceTiersInput,
  ): Promise<InventoryVariantView> {
    const variant = await this.variants.findByIdWithProduct(id);
    if (!variant) {
      throw new NotFoundException('واریانت یافت نشد');
    }
    const seen = new Set<number>();
    for (const tier of input.tiers) {
      if (seen.has(tier.minQty)) {
        throw new BadRequestException('هر حداقل تعداد فقط یک بار باید تعریف شود');
      }
      seen.add(tier.minQty);
    }
    await this.variants.replacePriceTiers(id, input.tiers);
    const fresh = await this.variants.findByIdWithPriceTiers(id);
    return toView({ ...variant, ...(fresh ?? variant) });
  }
}

type VariantRow = NonNullable<
  Awaited<ReturnType<ProductVariantRepository['findByIdWithProduct']>>
> & {
  priceTiers?: Array<{ minQty: number; unitPrice: number }>;
};

function toView(variant: VariantRow): InventoryVariantView {
  return {
    id: variant.id,
    productId: variant.productId,
    productTitle: variant.product.title,
    productSlug: variant.product.slug,
    productBasePrice: variant.product.basePrice,
    sku: variant.sku,
    colorName: variant.colorName,
    stockQty: variant.stockQty,
    priceOverride: variant.priceOverride,
    costPrice: variant.costPrice,
    weightGrams: variant.weightGrams,
    isActive: variant.isActive,
    priceTiers: variant.priceTiers ?? [],
    updatedAt: variant.updatedAt.toISOString(),
  };
}
