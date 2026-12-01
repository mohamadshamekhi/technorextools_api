import { Injectable, Logger } from '@nestjs/common';
import { ProductPriceLogRepository } from './repositories/product-price-log.repository';

export type PriceLogSource =
  'admin_product' | 'admin_inventory' | 'admin_variant' | 'bulk_update' | 'crawler';

/** Who/what caused a price write — threaded from the entry point down to the log row. */
export interface PriceChangeContext {
  source: PriceLogSource;
  actorId?: string | null;
  crawlerRunId?: string | null;
}

export interface PriceChange {
  productId: string;
  variantId?: string | null;
  sku?: string | null;
  field: 'basePrice' | 'priceOverride' | 'costPrice';
  oldValue: number | null;
  newValue: number | null;
}

/**
 * Writes the per-product price audit trail. No-op changes are dropped. A logging failure
 * never fails the price write that already landed — it's logged and swallowed.
 */
@Injectable()
export class PriceLogService {
  private readonly logger = new Logger('PriceLog');

  constructor(private readonly logs: ProductPriceLogRepository) {}

  async record(ctx: PriceChangeContext, changes: PriceChange[], auto = false): Promise<void> {
    const rows = changes
      .filter((c) => c.oldValue !== c.newValue)
      .map((c) => ({
        productId: c.productId,
        variantId: c.variantId ?? null,
        sku: c.sku ?? null,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        source: ctx.source,
        auto,
        actorId: ctx.actorId ?? null,
        crawlerRunId: ctx.crawlerRunId ?? null,
      }));
    try {
      await this.logs.createMany(rows);
    } catch (err: unknown) {
      this.logger.error(
        `price log write failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
