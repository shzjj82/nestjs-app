import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WikiStorageObjectEntity } from './entity/wiki-storage-object.entity';
import { WikiTokenUsageEntity } from './entity/wiki-token-usage.entity';
import { UsageController } from './usage.controller';
import { UsageService } from './usage.service';

@Module({
  imports: [TypeOrmModule.forFeature([WikiStorageObjectEntity, WikiTokenUsageEntity])],
  controllers: [UsageController],
  providers: [UsageService],
  exports: [UsageService],
})
export class UsageModule {}
