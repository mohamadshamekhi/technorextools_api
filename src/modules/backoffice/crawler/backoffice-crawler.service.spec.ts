import { NotFoundException } from '@nestjs/common';
import type { CrawlerService } from '../../crawler/crawler.service';
import type { CrawlerJobRepository } from '../../crawler/repositories/crawler-job.repository';
import type { CrawlerRunRepository } from '../../crawler/repositories/crawler-run.repository';
import { BackofficeCrawlerService } from './backoffice-crawler.service';

const run = {
  id: 'r1',
  jobId: 'j1',
  startedAt: new Date('2026-12-01T10:00:00Z'),
  finishedAt: new Date('2026-12-01T10:02:00Z'),
  status: 'success',
  checkedCount: 10,
  updatedCount: 3,
  errorCount: 1,
  notFoundCount: 2,
  errors: [{ sku: 'X', error: 'boom' }],
  changes: [{ sku: 'A', oldPrice: 100, newPrice: 120 }],
  notFound: null,
};

function make(found: unknown) {
  const runs = { findById: jest.fn().mockResolvedValue(found) } as unknown as CrawlerRunRepository;
  const jobs = {
    findById: jest.fn().mockResolvedValue({ id: 'j1', name: 'بررسی موجودی' }),
  } as unknown as CrawlerJobRepository;
  return new BackofficeCrawlerService(jobs, runs, {} as CrawlerService);
}

describe('BackofficeCrawlerService.getRun', () => {
  it('returns counts, duration and per-item arrays', async () => {
    const view = await make(run).getRun('r1');
    expect(view).toMatchObject({
      jobName: 'بررسی موجودی',
      unchangedCount: 4,
      durationMs: 120_000,
      changes: [{ sku: 'A' }],
      notFound: [],
    });
  });

  it('404s for a missing run', async () => {
    await expect(make(null).getRun('r1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
