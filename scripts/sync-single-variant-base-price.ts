/**
 * One-off backfill: for every product with exactly one variant whose `priceOverride`
 * differs from `basePrice`, set `basePrice = priceOverride`.
 * Dry run by default; pass `--apply` to write.
 *   npx ts-node scripts/sync-single-variant-base-price.ts [--apply]
 */
import { PrismaClient } from '@prisma/client';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  try {
    const products = await prisma.product.findMany({
      select: {
        id: true,
        title: true,
        basePrice: true,
        variants: { select: { priceOverride: true } },
      },
    });
    let fixed = 0;
    for (const p of products) {
      const only = p.variants.length === 1 ? p.variants[0] : undefined;
      if (!only || only.priceOverride === null || only.priceOverride === p.basePrice) continue;
      fixed++;
      console.log(`${p.title}: ${p.basePrice} -> ${only.priceOverride}`);
      if (apply) {
        await prisma.product.update({
          where: { id: p.id },
          data: { basePrice: only.priceOverride },
        });
      }
    }
    console.log(`${apply ? 'updated' : 'would update'} ${fixed} of ${products.length} products`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
