import { ProductPriceSyncService } from '../catalog/product-price-sync.service';
import { PriceLogService } from '../catalog/price-log.service';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { CrawlerJob } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CrawlerJobRepository } from './repositories/crawler-job.repository';
import { CrawlerRunRepository } from './repositories/crawler-run.repository';

const SITE = 'https://pumaair.ir';
const WC_PRODUCTS = `${SITE}/wp-json/wc/store/v1/products`;
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36';
const TICK_MS = 60_000; // check every minute if any job is due

/** Minutes between runs for each schedule string. */
const SCHEDULE_MINUTES: Record<string, number> = {
  every_30m: 30,
  every_1h: 60,
  every_6h: 360,
  every_12h: 720,
  every_24h: 1440,
};

export type CrawlerChange = {
  sku: string;
  variantId: string;
  productId: string;
  productTitle: string;
  sourceUrl: string | null;
  /** Effective price before/after (`priceOverride ?? basePrice`), Toman. */
  oldPrice: number;
  newPrice: number;
  oldStockQty: number;
  newStockQty: number;
};

export type CrawlerNotFound = {
  sku: string;
  name: string | null;
  sourceUrl: string | null;
};

export interface CrawlerRunResult {
  checkedCount: number;
  updatedCount: number;
  errorCount: number;
  errors: Array<{ sku: string; error: string }>;
  changes: CrawlerChange[];
  notFound: CrawlerNotFound[];
}

type SyncOutcome =
  { kind: 'unchanged' } | { kind: 'not_found' } | { kind: 'updated'; change: CrawlerChange };

@Injectable()
export class CrawlerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Crawler');
  private timer?: NodeJS.Timeout;
  private runningJobs = new Set<string>();

  constructor(
    private readonly jobs: CrawlerJobRepository,
    private readonly runs: CrawlerRunRepository,
    private readonly prisma: PrismaService,
    private readonly priceSync: ProductPriceSyncService,
    private readonly priceLog: PriceLogService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
    this.logger.log('crawler scheduler started (tick every 60s)');
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    const activeJobs = await this.jobs.findActive();
    for (const job of activeJobs) {
      if (this.runningJobs.has(job.id)) continue;
      if (this.isDue(job)) {
        void this.executeJob(job.id);
      }
    }
  }

  private isDue(job: CrawlerJob): boolean {
    const intervalMin = SCHEDULE_MINUTES[job.schedule];
    if (!intervalMin) return false;
    if (!job.lastRunAt) return true; // never ran
    const elapsed = (Date.now() - job.lastRunAt.getTime()) / 60_000;
    return elapsed >= intervalMin;
  }

  /** Public: trigger a job manually. Returns the runId. */
  async triggerJob(jobId: string): Promise<string> {
    if (this.runningJobs.has(jobId)) {
      throw new Error('این job هم‌اکنون در حال اجراست');
    }
    const run = await this.runs.create({
      job: { connect: { id: jobId } },
      startedAt: new Date(),
      status: 'running',
    });
    void this.executeJob(jobId, run.id);
    return run.id;
  }

  private async executeJob(jobId: string, existingRunId?: string): Promise<void> {
    this.runningJobs.add(jobId);
    const runId =
      existingRunId ??
      (
        await this.runs.create({
          job: { connect: { id: jobId } },
          startedAt: new Date(),
          status: 'running',
        })
      ).id;

    await this.jobs.update(jobId, { lastStatus: 'running' });

    try {
      const result = await this.runCrawler(runId);
      await this.runs.update(runId, {
        finishedAt: new Date(),
        status: 'success',
        checkedCount: result.checkedCount,
        updatedCount: result.updatedCount,
        errorCount: result.errorCount,
        notFoundCount: result.notFound.length,
        errors: result.errors.length ? result.errors : undefined,
        changes: result.changes.length ? result.changes : undefined,
        notFound: result.notFound.length ? result.notFound : undefined,
      });
      await this.jobs.update(jobId, {
        lastRunAt: new Date(),
        lastStatus: result.errorCount > 0 ? 'success' : 'success',
      });
      this.logger.log(
        `job ${jobId} done — checked=${result.checkedCount} updated=${result.updatedCount} errors=${result.errorCount}`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`job ${jobId} failed: ${msg}`);
      await this.runs.update(runId, {
        finishedAt: new Date(),
        status: 'failed',
        errors: [{ sku: '_job', error: msg }],
      });
      await this.jobs.update(jobId, { lastRunAt: new Date(), lastStatus: 'failed' });
    } finally {
      this.runningJobs.delete(jobId);
    }
  }

  private async runCrawler(runId: string): Promise<CrawlerRunResult> {
    const result: CrawlerRunResult = {
      checkedCount: 0,
      updatedCount: 0,
      errorCount: 0,
      errors: [],
      changes: [],
      notFound: [],
    };

    // Fetch all products from pumaair.ir (paginated)
    const sourceProducts = await this.fetchAllSourceProducts();
    this.logger.log(`fetched ${sourceProducts.length} products from pumaair.ir`);

    for (const sp of sourceProducts) {
      if (!sp.sku) continue;
      result.checkedCount++;
      try {
        const outcome = await this.syncProduct(sp, runId);
        if (outcome.kind === 'updated') {
          result.updatedCount++;
          result.changes.push(outcome.change);
        } else if (outcome.kind === 'not_found') {
          result.notFound.push({
            sku: sp.sku,
            name: sp.name ?? null,
            sourceUrl: sp.permalink ?? null,
          });
        }
      } catch (err: unknown) {
        result.errorCount++;
        result.errors.push({
          sku: sp.sku,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return result;
  }

  /** Syncs one source product onto its variant and reports what changed. */
  private async syncProduct(sp: SourceProduct, runId: string): Promise<SyncOutcome> {
    const inStock = sp.is_in_stock;
    const price = this.toman(sp.prices);
    const isContactUs = !inStock || price === null;

    // Find matching variant by SKU
    const variant = await this.prisma.productVariant.findUnique({
      where: { sku: sp.sku },
      select: {
        id: true,
        stockQty: true,
        priceOverride: true,
        productId: true,
        product: { select: { basePrice: true, title: true } },
      },
    });
    if (!variant) return { kind: 'not_found' };

    const newStockQty = isContactUs ? 1 : 2;
    const stockChanged = variant.stockQty !== newStockQty;

    // Price: use priceOverride if set, else basePrice
    let priceChanged = false;
    const priceUpdates: Record<string, unknown> = {};
    if (price !== null) {
      if (variant.priceOverride !== null) {
        if (variant.priceOverride !== price) {
          priceUpdates.priceOverride = price;
          priceChanged = true;
        }
      } else {
        if (variant.product.basePrice !== price) {
          priceChanged = true;
        }
      }
    }

    if (!stockChanged && !priceChanged) return { kind: 'unchanged' };

    // Update variant (stockQty + optionally priceOverride)
    await this.prisma.productVariant.update({
      where: { id: variant.id },
      data: { stockQty: newStockQty, ...priceUpdates },
    });

    // Update product basePrice if no priceOverride and price changed
    if (priceChanged && price !== null && variant.priceOverride === null) {
      await this.prisma.product.update({
        where: { id: variant.productId },
        data: { basePrice: price },
      });
    }
    const ctx = { source: 'crawler' as const, crawlerRunId: runId };
    if (priceChanged && price !== null) {
      await this.priceLog.record(ctx, [
        variant.priceOverride !== null
          ? {
              productId: variant.productId,
              variantId: variant.id,
              sku: sp.sku,
              field: 'priceOverride',
              oldValue: variant.priceOverride,
              newValue: price,
            }
          : {
              productId: variant.productId,
              field: 'basePrice',
              oldValue: variant.product.basePrice,
              newValue: price,
            },
      ]);
      // Single-variant product: keep basePrice equal to the variant's price.
      await this.priceSync.syncBasePriceFromVariant(variant.productId, ctx);
    }

    const oldPrice = variant.priceOverride ?? variant.product.basePrice;
    return {
      kind: 'updated',
      change: {
        sku: sp.sku,
        variantId: variant.id,
        productId: variant.productId,
        productTitle: variant.product.title,
        sourceUrl: sp.permalink ?? null,
        oldPrice,
        newPrice: priceChanged && price !== null ? price : oldPrice,
        oldStockQty: variant.stockQty,
        newStockQty,
      },
    };
  }

  private toman(prices: SourceProduct['prices']): number | null {
    const raw = prices?.price;
    if (!raw || raw === '0') return null;
    const value =
      parseInt(raw, 10) / Math.pow(10, parseInt(prices?.currency_minor_unit ?? '0', 10));
    const isToman = (prices?.currency_code ?? '').toUpperCase() !== 'IRR';
    return Math.round(isToman ? value : value / 10);
  }

  private async fetchAllSourceProducts(): Promise<SourceProduct[]> {
    const all: SourceProduct[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
      const url = `${WC_PRODUCTS}?per_page=${perPage}&page=${page}`;
      const data = await this.fetchJson<SourceProduct[]>(url);
      if (!data.length) break;
      all.push(...data);
      if (data.length < perPage) break;
      page++;
      await sleep(300); // polite delay
    }
    return all;
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const { default: https } = await import('https');
    const { default: http } = await import('http');
    return new Promise((resolve, reject) => {
      const mod = url.startsWith('https') ? https : http;
      const req = mod.get(
        url,
        { headers: { 'User-Agent': UA, Accept: 'application/json' } },
        (res) => {
          let body = '';
          res.on('data', (chunk: string) => (body += chunk));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body) as T);
            } catch {
              reject(new Error(`invalid JSON from ${url}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(30_000, () => {
        req.destroy();
        reject(new Error(`timeout: ${url}`));
      });
    });
  }

  isRunning(jobId: string): boolean {
    return this.runningJobs.has(jobId);
  }
}

interface SourceProduct {
  sku: string;
  name?: string;
  permalink?: string;
  is_in_stock: boolean;
  prices: {
    price: string;
    currency_code: string;
    currency_minor_unit: string;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
