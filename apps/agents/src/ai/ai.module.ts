import { Module } from '@nestjs/common';
import { CHAT_MODEL } from './chat-model.port';
import { LangChainChatModel } from './langchain-chat.model';

@Module({
  providers: [LangChainChatModel, { provide: CHAT_MODEL, useExisting: LangChainChatModel }],
  exports: [CHAT_MODEL, LangChainChatModel],
})
export class AiModule {}
