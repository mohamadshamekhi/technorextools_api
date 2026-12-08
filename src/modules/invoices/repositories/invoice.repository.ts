import { Injectable } from '@nestjs/common';
import type { Invoice, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

/** All Prisma access for the `invoices` collection (lines/parties are embedded types). */
@Injectable()
export class InvoiceRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.InvoiceCreateInput): Promise<Invoice> {
    return this.prisma.invoice.create({ data });
  }

  findById(id: string): Promise<Invoice | null> {
    return this.prisma.invoice.findUnique({ where: { id } });
  }

  findByPublicToken(publicToken: string): Promise<Invoice | null> {
    return this.prisma.invoice.findUnique({ where: { publicToken } });
  }

  /** Live (not cancelled) invoices of one kind for an order — one per order per kind. */
  findLiveForOrder(orderId: string, kind: Invoice['kind']): Promise<Invoice | null> {
    return this.prisma.invoice.findFirst({
      where: { orderId, kind, status: { not: 'cancelled' } },
    });
  }

  update(id: string, data: Prisma.InvoiceUpdateInput): Promise<Invoice> {
    return this.prisma.invoice.update({ where: { id }, data });
  }

  /**
   * Compare-and-set status flip: only succeeds while the row is still `from`, so two
   * concurrent converts/cancels cannot both win. Returns whether this call won.
   */
  async transition(
    id: string,
    from: Invoice['status'],
    data: Prisma.InvoiceUpdateManyMutationInput,
  ): Promise<boolean> {
    const res = await this.prisma.invoice.updateMany({ where: { id, status: from }, data });
    return res.count === 1;
  }

  async paginate(
    where: Prisma.InvoiceWhereInput,
    skip: number,
    take: number,
  ): Promise<{ items: Invoice[]; total: number }> {
    const [items, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({ where, skip, take, orderBy: { issuedAt: 'desc' } }),
      this.prisma.invoice.count({ where }),
    ]);
    return { items, total };
  }
}
