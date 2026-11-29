import { Injectable, NotFoundException } from '@nestjs/common';
import type { CrawlerJob, CrawlerRun } from '@prisma/client';
import { CrawlerService } from '../../crawler/crawler.service';
import { CrawlerJobRepository } from '../../crawler/repositories/crawler-job.repository';
import { CrawlerRunRepository } from '../../crawler/repositories/crawler-run.repository';
import type {
  CreateCrawlerJobInput,
  ListRunsQuery,
  UpdateCrawlerJobInput,
} from './backoffice-crawler.schemas';

export interface CrawlerJobView {
  id: string;
  name: string;
  schedule: string;
  isActive: boolean;
  lastRunAt: string | null;
  lastStatus: string;
  isRunning: boolean;
  createdAt: string;
}

export interface CrawlerRunView {
  id: string;
  jobId: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  checkedCount: number;
  updatedCount: number;
  errorCount: number;
  errors: Array<{ sku: string; error: string }> | null;
}

@Injectable()
export class BackofficeCrawlerService {
  constructor(
    private readonly jobs: CrawlerJobRepository,
    private readonly runs: CrawlerRunRepository,
    private readonly crawler: CrawlerService,
  ) {}

  async listJobs(): Promise<CrawlerJobView[]> {
    const jobs = await this.jobs.findAll();
    return jobs.map((j) => this.toJobView(j));
  }

  async createJob(input: CreateCrawlerJobInput): Promise<CrawlerJobView> {
    const job = await this.jobs.create({ ...input });
    return this.toJobView(job);
  }

  async updateJob(id: string, input: UpdateCrawlerJobInput): Promise<CrawlerJobView> {
    await this.ensureExists(id);
    const job = await this.jobs.update(id, input);
    return this.toJobView(job);
  }

  async deleteJob(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.jobs.delete(id);
  }

  async triggerJob(id: string): Promise<{ runId: string }> {
    await this.ensureExists(id);
    const runId = await this.crawler.triggerJob(id);
    return { runId };
  }

  async listRuns(
    jobId: string,
    query: ListRunsQuery,
  ): Promise<{ items: CrawlerRunView[]; total: number; skip: number; take: number }> {
    await this.ensureExists(jobId);
    const { items, total } = await this.runs.listByJob(jobId, query.skip, query.take);
    return {
      items: items.map((r) => this.toRunView(r)),
      total,
      skip: query.skip,
      take: query.take,
    };
  }

  private async ensureExists(id: string): Promise<void> {
    const job = await this.jobs.findById(id);
    if (!job) throw new NotFoundException('کرالر job یافت نشد');
  }

  private toJobView(job: CrawlerJob): CrawlerJobView {
    return {
      id: job.id,
      name: job.name,
      schedule: job.schedule,
      isActive: job.isActive,
      lastRunAt: job.lastRunAt?.toISOString() ?? null,
      lastStatus: job.lastStatus,
      isRunning: this.crawler.isRunning(job.id),
      createdAt: job.createdAt.toISOString(),
    };
  }

  private toRunView(run: CrawlerRun): CrawlerRunView {
    return {
      id: run.id,
      jobId: run.jobId,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      status: run.status,
      checkedCount: run.checkedCount,
      updatedCount: run.updatedCount,
      errorCount: run.errorCount,
      errors: run.errors as Array<{ sku: string; error: string }> | null,
    };
  }
}
