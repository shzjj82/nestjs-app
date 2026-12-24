import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { ApiDoc, MQTT_GROUPS, MQTT_PATTERNS, sharePattern } from '@app/common';
import { WikiSpeechService } from './speech.service';

@Controller()
export class WikiSpeechController {
  constructor(private readonly speech: WikiSpeechService) {}

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_AGENTS_ASR))
  @ApiDoc({ name: 'Wiki 语音识别' })
  transcribe(payload: Record<string, unknown>) {
    return this.speech.transcribe(payload);
  }
}
