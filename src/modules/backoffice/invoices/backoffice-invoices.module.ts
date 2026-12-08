import { Module } from '@nestjs/common';
import { InvoicesModule } from '../../invoices/invoices.module';
import { BackofficeInvoicesController } from './backoffice-invoices.controller';

@Module({
  imports: [InvoicesModule],
  controllers: [BackofficeInvoicesController],
})
export class BackofficeInvoicesModule {}
