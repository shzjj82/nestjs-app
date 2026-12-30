import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { mqttClientOptions, WIKI_CLIENT } from '@app/common';
import { AiModule } from '../../ai/ai.module';
import { ConversationsModule } from '../conversations/conversations.module';
import { PromptsModule } from '../prompts/prompts.module';
import { RagModule } from '../rag/rag.module';
import { AgentChatRunner } from './agent/runner';
import { ChatController } from './chat.controller';
import { ChatHttpController } from './chat-http.controller';
import { ChatService } from './chat.service';
import { ChatToolChooser } from './tool-choice';

@Module({
  imports: [
    AiModule,
    RagModule,
    ConversationsModule,
    PromptsModule,
    ClientsModule.register([
      {
        name: WIKI_CLIENT,
        ...mqttClientOptions('agents-chat'),
      },
    ]),
  ],
  controllers: [ChatController, ChatHttpController],
  providers: [ChatService, ChatToolChooser, AgentChatRunner],
  exports: [ChatService],
})
export class ChatModule {}
