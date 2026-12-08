import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '../../auth/token.types';
import {
  createInvoiceSchema,
  fromOrderSchema,
  listInvoicesQuerySchema,
  updateInvoiceSchema,
  type CreateInvoiceInput,
  type FromOrderInput,
  type ListInvoicesQuery,
  type UpdateInvoiceInput,
} from '../../invoices/invoices.schemas';
import { InvoicesService } from '../../invoices/invoices.service';

/** Admin panel — proformas & sales invoices. Path: `/api/v1/backoffice/invoices`. */
@Controller('backoffice/invoices')
export class BackofficeInvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @RequirePermissions('invoices.view')
  @Get()
  list(@Query(new ZodValidationPipe(listInvoicesQuerySchema)) query: ListInvoicesQuery) {
    return this.invoices.list(query);
  }

  @RequirePermissions('invoices.view')
  @Get(':id')
  getById(@Param('id') id: string) {
    return this.invoices.getById(id);
  }

  @RequirePermissions('invoices.manage')
  @Post()
  create(
    @Body(new ZodValidationPipe(createInvoiceSchema)) body: CreateInvoiceInput,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.create(body, user.id);
  }

  @RequirePermissions('invoices.manage')
  @Post('from-order/:orderNumber')
  fromOrder(
    @Param('orderNumber') orderNumber: string,
    @Body(new ZodValidationPipe(fromOrderSchema)) body: FromOrderInput,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.fromOrder(orderNumber, body, user.id);
  }

  @RequirePermissions('invoices.manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateInvoiceSchema)) body: UpdateInvoiceInput,
  ) {
    return this.invoices.update(id, body);
  }

  @RequirePermissions('invoices.manage')
  @Post(':id/convert')
  convert(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.invoices.convert(id, user.id);
  }

  @RequirePermissions('invoices.manage')
  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.invoices.cancel(id);
  }
}
