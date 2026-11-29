import { Module } from '@nestjs/common';
import { CrawlerService } from './crawler.service';
import { CrawlerJobRepository } from './repositories/crawler-job.repository';
import { CrawlerRunRepository } from './repositories/crawler-run.repository';

@Module({
  providers: [CrawlerService, CrawlerJobRepository, CrawlerRunRepository],
  exports: [CrawlerService, CrawlerJobRepository, CrawlerRunRepository],
})
export class CrawlerModule {}
