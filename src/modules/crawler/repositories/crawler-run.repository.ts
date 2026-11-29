import { Injectable } from '@nestjs/common';
import type { CrawlerRun, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

@Injectable()
export class CrawlerRunRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.CrawlerRunCreateInput): Promise<CrawlerRun> {
    return this.prisma.crawlerRun.create({ data });
  }

  update(id: string, data: Prisma.CrawlerRunUpdateInput): Promise<CrawlerRun> {
    return this.prisma.crawlerRun.update({ where: { id }, data });
  }

  listByJob(
    jobId: string,
    skip: number,
    take: number,
  ): Promise<{ items: CrawlerRun[]; total: number }> {
    return this.prisma
      .$transaction([
        this.prisma.crawlerRun.findMany({
          where: { jobId },
          orderBy: { startedAt: 'desc' },
          skip,
          take,
        }),
        this.prisma.crawlerRun.count({ where: { jobId } }),
      ])
      .then(([items, total]) => ({ items, total }));
  }
}
