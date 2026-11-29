import { Module } from '@nestjs/common';
import { CrawlerModule } from '../../crawler/crawler.module';
import { BackofficeCrawlerController } from './backoffice-crawler.controller';
import { BackofficeCrawlerService } from './backoffice-crawler.service';

@Module({
  imports: [CrawlerModule],
  controllers: [BackofficeCrawlerController],
  providers: [BackofficeCrawlerService],
})
export class BackofficeCrawlerModule {}
