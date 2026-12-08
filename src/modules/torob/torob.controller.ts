import { Body, Controller, Headers, HttpCode, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { parseTorobRequest } from './torob.schemas';
import { TorobService, type TorobResult } from './torob.service';

/**
 * Torob product API v3 (`POST /api/v1/torob/v3/products`). Like `payment`, it sits
 * at the API root: Torob's crawler — not a consumer app — calls it. Auth is Torob's
 * own EdDSA JWT (`X-Torob-Token`), not our session, so the route is `@Public`.
 * Errors use Torob's `{ error }` body instead of our error envelope, by spec.
 */
@Controller('torob')
export class TorobController {
  constructor(private readonly torob: TorobService) {}

  @Public()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Post('v3/products')
  @HttpCode(200)
  async products(
    @Headers('x-torob-token') token: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TorobResult | { error: string }> {
    const auth = this.torob.authenticate(token);
    if (!auth.ok) {
      res.status(auth.status);
      return { error: auth.error };
    }
    const parsed = parseTorobRequest(body);
    if (!parsed.ok) {
      res.status(400);
      return { error: parsed.error };
    }
    return this.torob.list(parsed.request);
  }
}
