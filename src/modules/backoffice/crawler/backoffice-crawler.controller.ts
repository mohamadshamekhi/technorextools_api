import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  createCrawlerJobSchema,
  jobIdParamSchema,
  runIdParamSchema,
  listRunsQuerySchema,
  updateCrawlerJobSchema,
  type CreateCrawlerJobInput,
  type ListRunsQuery,
  type UpdateCrawlerJobInput,
} from './backoffice-crawler.schemas';
import {
  BackofficeCrawlerService,
  type CrawlerJobView,
  type CrawlerRunDetailView,
  type CrawlerRunView,
} from './backoffice-crawler.service';

/** Admin panel — consumed by `abzar/backoffice`. Path: `/api/v1/backoffice/crawler`. */
@Controller('backoffice/crawler')
export class BackofficeCrawlerController {
  constructor(private readonly service: BackofficeCrawlerService) {}

  @Get('jobs')
  @RequirePermissions('crawler.manage')
  listJobs(): Promise<CrawlerJobView[]> {
    return this.service.listJobs();
  }

  @Post('jobs')
  @RequirePermissions('crawler.manage')
  createJob(
    @Body(new ZodValidationPipe(createCrawlerJobSchema)) body: CreateCrawlerJobInput,
  ): Promise<CrawlerJobView> {
    return this.service.createJob(body);
  }

  @Patch('jobs/:id')
  @RequirePermissions('crawler.manage')
  updateJob(
    @Param(new ZodValidationPipe(jobIdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(updateCrawlerJobSchema)) body: UpdateCrawlerJobInput,
  ): Promise<CrawlerJobView> {
    return this.service.updateJob(params.id, body);
  }

  @Delete('jobs/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions('crawler.manage')
  async deleteJob(
    @Param(new ZodValidationPipe(jobIdParamSchema)) params: { id: string },
  ): Promise<void> {
    await this.service.deleteJob(params.id);
  }

  @Post('jobs/:id/run')
  @RequirePermissions('crawler.manage')
  triggerJob(
    @Param(new ZodValidationPipe(jobIdParamSchema)) params: { id: string },
  ): Promise<{ runId: string }> {
    return this.service.triggerJob(params.id);
  }

  @Get('jobs/:id/runs')
  @RequirePermissions('crawler.manage')
  listRuns(
    @Param(new ZodValidationPipe(jobIdParamSchema)) params: { id: string },
    @Query(new ZodValidationPipe(listRunsQuerySchema)) query: ListRunsQuery,
  ): Promise<{ items: CrawlerRunView[]; total: number; skip: number; take: number }> {
    return this.service.listRuns(params.id, query);
  }

  @Get('runs/:runId')
  @RequirePermissions('crawler.manage')
  getRun(
    @Param(new ZodValidationPipe(runIdParamSchema)) params: { runId: string },
  ): Promise<CrawlerRunDetailView> {
    return this.service.getRun(params.runId);
  }
}
