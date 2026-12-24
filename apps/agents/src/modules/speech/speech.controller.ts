import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { ApiDoc, MQTT_GROUPS, MQTT_PATTERNS, sharePattern } from '@app/common';
import { SpeechService } from './speech.service';

@Controller()
export class SpeechController {
  constructor(private readonly speech: SpeechService) {}

  @MessagePattern(sharePattern(MQTT_GROUPS.AGENTS, MQTT_PATTERNS.AGENTS_ASR))
  @ApiDoc({ name: '语音识别', description: '上传整段 WAV 或 Ogg 音频，返回文字。最长 120 秒。' })
  transcribe(payload: unknown) {
    return this.speech.transcribe(payload);
  }
}
