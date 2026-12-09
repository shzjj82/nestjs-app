import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { AGENTS_CLIENT, MQTT_PATTERNS } from '@app/common';
import { callDownstream } from '../../common/downstream';
import { omitUsage, UsageService } from '../usage/usage.service';

/** 编辑器识图。 */
@Injectable()
export class WikiVisionService implements OnModuleInit {
  constructor(
    @Inject(AGENTS_CLIENT) private readonly agents: ClientProxy,
    private readonly usage: UsageService,
  ) {}

  async onModuleInit() {
    await this.agents.connect();
  }

  async parse(payload: Record<string, unknown>) {
    const result = await callDownstream<Record<string, unknown>>(
      this.agents,
      MQTT_PATTERNS.AGENTS_VISION_PARSE,
      payload,
      90_000,
      '识图服务不可用',
    );
    await this.usage.rememberTokens(payload, 'vision', result.usage);
    return omitUsage(result);
  }
}
