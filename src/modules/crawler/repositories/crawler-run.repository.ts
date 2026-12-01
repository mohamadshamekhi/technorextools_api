import { Injectable } from '@nestjs/common';
import type { CrawlerRun, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

/** List rows skip the heavy per-item arrays; the detail read loads them. */
export type CrawlerRunSummary = Omit<CrawlerRun, 'changes' | 'notFound'>;

@Injectable()
export class CrawlerRunRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.CrawlerRunCreateInput): Promise<CrawlerRun> {
    return this.prisma.crawlerRun.create({ data });
  }

  update(id: string, data: Prisma.CrawlerRunUpdateInput): Promise<CrawlerRun> {
    return this.prisma.crawlerRun.update({ where: { id }, data });
  }

  findById(id: string): Promise<CrawlerRun | null> {
    return this.prisma.crawlerRun.findUnique({ where: { id } });
  }

  listByJob(
    jobId: string,
    skip: number,
    take: number,
  ): Promise<{ items: CrawlerRunSummary[]; total: number }> {
    return this.prisma
      .$transaction([
        this.prisma.crawlerRun.findMany({
          where: { jobId },
          omit: { changes: true, notFound: true },
          orderBy: { startedAt: 'desc' },
          skip,
          take,
        }),
        this.prisma.crawlerRun.count({ where: { jobId } }),
      ])
      .then(([items, total]) => ({ items, total }));
  }
}
