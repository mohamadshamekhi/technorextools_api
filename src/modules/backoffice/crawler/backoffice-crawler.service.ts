import { Injectable, NotFoundException } from '@nestjs/common';
import type { CrawlerJob } from '@prisma/client';
import { CrawlerService } from '../../crawler/crawler.service';
import { CrawlerJobRepository } from '../../crawler/repositories/crawler-job.repository';
import {
  CrawlerRunRepository,
  type CrawlerRunSummary,
} from '../../crawler/repositories/crawler-run.repository';
import type { CrawlerChange, CrawlerNotFound } from '../../crawler/crawler.service';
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
  notFoundCount: number;
  /** checked − updated − notFound − errors. */
  unchangedCount: number;
  durationMs: number | null;
  errors: Array<{ sku: string; error: string }> | null;
}

export interface CrawlerRunDetailView extends CrawlerRunView {
  jobName: string;
  changes: CrawlerChange[];
  notFound: CrawlerNotFound[];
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

  async getRun(runId: string): Promise<CrawlerRunDetailView> {
    const run = await this.runs.findById(runId);
    if (!run) throw new NotFoundException('اجرای کرالر یافت نشد');
    const job = await this.jobs.findById(run.jobId);
    return {
      ...this.toRunView(run),
      jobName: job?.name ?? '—',
      changes: (run.changes as CrawlerChange[] | null) ?? [],
      notFound: (run.notFound as CrawlerNotFound[] | null) ?? [],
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

  private toRunView(run: CrawlerRunSummary): CrawlerRunView {
    return {
      id: run.id,
      jobId: run.jobId,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      status: run.status,
      checkedCount: run.checkedCount,
      updatedCount: run.updatedCount,
      errorCount: run.errorCount,
      notFoundCount: run.notFoundCount,
      unchangedCount: Math.max(
        0,
        run.checkedCount - run.updatedCount - run.notFoundCount - run.errorCount,
      ),
      durationMs: run.finishedAt ? run.finishedAt.getTime() - run.startedAt.getTime() : null,
      errors: run.errors as Array<{ sku: string; error: string }> | null,
    };
  }
}
