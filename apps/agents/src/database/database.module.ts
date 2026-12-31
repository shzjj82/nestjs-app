import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { agentsDatabaseUrl } from '@app/common';
import { AGENTS_ENTITIES } from '../entities';
import { InitAgentsSchema1760000003000 } from './migrations/1760000003000-init-agents-schema';
import { VisionJobs1760000003100 } from './migrations/1760000003100-vision-jobs';
import { VisionAccountId1760000003200 } from './migrations/1760000003200-vision-account-id';
import { AgentsCreatedUpdatedAt1760000003300 } from './migrations/1760000003300-created-updated-at';
import { RagChunks1760000003400 } from './migrations/1760000003400-rag-chunks';
import { ChatConversations1760000003500 } from './migrations/1760000003500-chat-conversations';
import { Ocr1760000003600 } from './migrations/1760000003600-ocr';
import { LinkifyBareCitations1760000003700 } from './migrations/1760000003700-linkify-bare-citations';
import { Prompts1760000003800 } from './migrations/1760000003800-prompts';
import { ChatTodoPrompt1760000003900 } from './migrations/1760000003900-chat-todo-prompt';
import { CiteFormat1760000004000 } from './migrations/1760000004000-cite-format';
import { CollapseMessageSources1760000004100 } from './migrations/1760000004100-collapse-message-sources';
import { OcrFormat1760000004200 } from './migrations/1760000004200-ocr-format';
import { RagChunkStructure1760000004300 } from './migrations/1760000004300-rag-chunk-structure';
import { ChatAgent1760000004400 } from './migrations/1760000004400-chat-agent';
import { RagAppDocIndex1760000004500 } from './migrations/1760000004500-rag-app-doc-index';

const sync = process.env.TYPEORM_SYNC === 'true';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: agentsDatabaseUrl(),
      entities: AGENTS_ENTITIES,
      synchronize: sync,
      migrationsRun: !sync,
      migrations: [
        InitAgentsSchema1760000003000,
        VisionJobs1760000003100,
        VisionAccountId1760000003200,
        AgentsCreatedUpdatedAt1760000003300,
        RagChunks1760000003400,
        ChatConversations1760000003500,
        Ocr1760000003600,
        LinkifyBareCitations1760000003700,
        Prompts1760000003800,
        ChatTodoPrompt1760000003900,
        CiteFormat1760000004000,
        CollapseMessageSources1760000004100,
        OcrFormat1760000004200,
        RagChunkStructure1760000004300,
        ChatAgent1760000004400,
        RagAppDocIndex1760000004500,
      ],
      logging: process.env.TYPEORM_LOGGING === 'true',
    }),
    TypeOrmModule.forFeature(AGENTS_ENTITIES),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}
