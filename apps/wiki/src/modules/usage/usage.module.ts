import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mqttClientOptions, UPLOAD_CLIENT } from '@app/common';
import { WikiStorageObjectEntity } from './entity/wiki-storage-object.entity';
import { WikiTokenUsageEntity } from './entity/wiki-token-usage.entity';
import { UsageController } from './usage.controller';
import { UsageService } from './usage.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([WikiStorageObjectEntity, WikiTokenUsageEntity]),
    ClientsModule.register([{ name: UPLOAD_CLIENT, ...mqttClientOptions('wiki-usage') }]),
  ],
  controllers: [UsageController],
  providers: [UsageService],
  exports: [UsageService],
})
export class UsageModule {}
