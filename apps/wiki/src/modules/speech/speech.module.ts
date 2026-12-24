import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { AGENTS_CLIENT, mqttClientOptions } from '@app/common';
import { UsageModule } from '../usage/usage.module';
import { WikiSpeechController } from './speech.controller';
import { WikiSpeechService } from './speech.service';

@Module({
  imports: [
    UsageModule,
    ClientsModule.register([{ name: AGENTS_CLIENT, ...mqttClientOptions('wiki-asr') }]),
  ],
  controllers: [WikiSpeechController],
  providers: [WikiSpeechService],
})
export class SpeechModule {}
