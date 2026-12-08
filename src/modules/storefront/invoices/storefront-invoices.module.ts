import { Module } from '@nestjs/common';
import { InvoicesModule } from '../../invoices/invoices.module';
import { StorefrontInvoicesController } from './storefront-invoices.controller';

@Module({
  imports: [InvoicesModule],
  controllers: [StorefrontInvoicesController],
})
export class StorefrontInvoicesModule {}
