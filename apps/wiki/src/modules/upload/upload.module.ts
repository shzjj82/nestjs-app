import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { UPLOAD_CLIENT, mqttClientOptions } from '@app/common';
import { UsageModule } from '../usage/usage.module';
import { WikiUploadController } from './upload.controller';
import { WikiUploadService } from './upload.service';

@Module({
  imports: [
    UsageModule,
    ClientsModule.register([{ name: UPLOAD_CLIENT, ...mqttClientOptions('wiki-upload') }]),
  ],
  controllers: [WikiUploadController],
  providers: [WikiUploadService],
})
export class UploadModule {}
