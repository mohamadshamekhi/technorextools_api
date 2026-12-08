import { Controller, Get, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../../common/decorators/public.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { publicTokenSchema } from '../../invoices/invoices.schemas';
import { InvoicesService } from '../../invoices/invoices.service';

/**
 * Public printable link for a customer's proforma / invoice. Path:
 * `/api/v1/storefront/invoices/:token` — the 192-bit random token is the only credential.
 */
@Controller('storefront/invoices')
export class StorefrontInvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':token')
  get(@Param('token', new ZodValidationPipe(publicTokenSchema)) token: string) {
    return this.invoices.getPublic(token);
  }
}
