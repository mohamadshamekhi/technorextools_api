import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

/** Atomic sequences for invoice numbering (`invoice_counters`). */
@Injectable()
export class InvoiceCounterRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Increments and returns `key`'s sequence in one atomic findAndModify. The very
   * first call for a key can race another one creating the row (unique key → P2002);
   * the loser simply retries the now-existing row.
   */
  async next(key: string): Promise<number> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const row = await this.prisma.invoiceCounter.upsert({
          where: { key },
          create: { key, seq: 1 },
          update: { seq: { increment: 1 } },
        });
        return row.seq;
      } catch (err) {
        const raced = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
        if (!raced || attempt >= 2) throw err;
      }
    }
  }
}
