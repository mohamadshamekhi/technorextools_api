import { Injectable } from '@nestjs/common';
import type { Prisma, ProductPriceLog } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

@Injectable()
export class ProductPriceLogRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createMany(data: Prisma.ProductPriceLogCreateManyInput[]): Promise<void> {
    if (data.length === 0) return;
    await this.prisma.productPriceLog.createMany({ data });
  }

  listByProduct(
    productId: string,
    skip: number,
    take: number,
  ): Promise<{ items: ProductPriceLog[]; total: number }> {
    return this.prisma
      .$transaction([
        this.prisma.productPriceLog.findMany({
          where: { productId },
          orderBy: { createdAt: 'desc' },
          skip,
          take,
        }),
        this.prisma.productPriceLog.count({ where: { productId } }),
      ])
      .then(([items, total]) => ({ items, total }));
  }
}
