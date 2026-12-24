import { Module } from '@nestjs/common';
import { ApiDocsModule, MQTT_GROUPS, MQTT_PATTERNS, sharePattern } from '@app/common';
import { AgentsController } from './agents.controller';
import { ChatModule } from './modules/chat/chat.module';
import { ConversationsModule } from './modules/conversations/conversations.module';
import { OcrModule } from './modules/ocr/ocr.module';
import { RagModule } from './modules/rag/rag.module';
import { SpeechModule } from './modules/speech/speech.module';
import { VisionModule } from './modules/vision/vision.module';

@Module({
  imports: [
    ChatModule,
    ConversationsModule,
    OcrModule,
    RagModule,
    VisionModule,
    SpeechModule,
    ApiDocsModule.forService({
      service: 'agents',
      label: '智能体模块',
      pattern: sharePattern(MQTT_GROUPS.AGENTS, MQTT_PATTERNS.AGENTS_API_DOCS),
    }),
  ],
  controllers: [AgentsController],
})
export class AgentsModule {}
