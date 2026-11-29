import { Injectable } from '@nestjs/common';
import type { CrawlerJob, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

@Injectable()
export class CrawlerJobRepository {
  constructor(private readonly prisma: PrismaService) {}

  findAll(): Promise<CrawlerJob[]> {
    return this.prisma.crawlerJob.findMany({ orderBy: { createdAt: 'asc' } });
  }

  findActive(): Promise<CrawlerJob[]> {
    return this.prisma.crawlerJob.findMany({ where: { isActive: true } });
  }

  findById(id: string): Promise<CrawlerJob | null> {
    return this.prisma.crawlerJob.findUnique({ where: { id } });
  }

  create(data: Prisma.CrawlerJobCreateInput): Promise<CrawlerJob> {
    return this.prisma.crawlerJob.create({ data });
  }

  update(id: string, data: Prisma.CrawlerJobUpdateInput): Promise<CrawlerJob> {
    return this.prisma.crawlerJob.update({ where: { id }, data });
  }

  delete(id: string): Promise<CrawlerJob> {
    return this.prisma.crawlerJob.delete({ where: { id } });
  }
}
