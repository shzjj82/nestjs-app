import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { AGENTS_CLIENT, MQTT_PATTERNS } from '@app/common';
import { callDownstream } from '../../common/downstream';
import { omitUsage, UsageService } from '../usage/usage.service';

const ASR_MS = 180_000;

/** 编辑器语音识别。用量按返回的 usage 记账；没有 token 字段时跳过。 */
@Injectable()
export class WikiSpeechService implements OnModuleInit {
  constructor(
    @Inject(AGENTS_CLIENT) private readonly agents: ClientProxy,
    private readonly usage: UsageService,
  ) {}

  async onModuleInit() {
    await this.agents.connect();
  }

  async transcribe(payload: Record<string, unknown>) {
    const result = await callDownstream<Record<string, unknown>>(
      this.agents,
      MQTT_PATTERNS.AGENTS_ASR,
      payload,
      ASR_MS,
      '语音识别服务不可用',
    );
    await this.usage.rememberTokens(payload, 'asr', result.usage);
    return omitUsage(result);
  }
}
