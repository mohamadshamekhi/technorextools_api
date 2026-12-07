import { Module } from '@nestjs/common';
import { TorobController } from './torob.controller';
import { TorobService } from './torob.service';

/** Torob product feed. Product/media repos come from the @Global catalog/media modules. */
@Module({
  controllers: [TorobController],
  providers: [TorobService],
})
export class TorobModule {}
