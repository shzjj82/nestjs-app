import { Module } from '@nestjs/common';
import { AiModule } from '../../ai/ai.module';
import { DatabaseModule } from '../../database/database.module';
import { VisionController } from './vision.controller';
import { VisionService } from './vision.service';

@Module({
  imports: [DatabaseModule, AiModule],
  controllers: [VisionController],
  providers: [VisionService],
})
export class VisionModule {}
