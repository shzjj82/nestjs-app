import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import {
  ApiDoc,
  DocsHandleLogInterceptor,
  MQTT_GROUPS,
  MQTT_PATTERNS,
  optionalString,
  sharePattern,
} from '@app/common';
import { UsageService } from './usage.service';

@Controller()
@UseInterceptors(DocsHandleLogInterceptor)
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_USAGE_QUERY))
  @ApiDoc({
    name: '查询用量',
    description: '登录后看自己的 token 时段合计，以及当前还在的文件。不接受传入别人的账号。',
  })
  query(payload: Record<string, unknown>) {
    return this.usage.query(payload);
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_USAGE_RECORD))
  @ApiDoc({
    name: '记录 token',
    description: '网关在流式对话结束后调用。失败由调用方忽略，不影响回复。',
  })
  record(payload: Record<string, unknown>) {
    const source = optionalString(payload.source) || 'chat';
    const dedupeKey = optionalString(payload.dedupeKey);
    return this.usage.rememberTokens(payload, source, payload.usage, dedupeKey);
  }
}
