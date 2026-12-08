import { Module } from '@nestjs/common';
import { InvoicesService } from './invoices.service';
import { InvoiceCounterRepository } from './repositories/invoice-counter.repository';
import { InvoiceRepository } from './repositories/invoice.repository';

/** Shared proforma / invoice engine — consumed by the backoffice and storefront controllers. */
@Module({
  providers: [InvoiceRepository, InvoiceCounterRepository, InvoicesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
