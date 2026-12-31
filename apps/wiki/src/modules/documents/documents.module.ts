import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AGENTS_CLIENT, NOTIFY_CLIENT, RagIndexNotify, mqttClientOptions } from '@app/common';
import { CategoriesModule } from '../categories/categories.module';
import { DocumentEntity } from '../../entities';
import { OpLogModule } from '../oplog/op-log.module';
import { TeamsModule } from '../teams/teams.module';
import { DocumentRealtimePush } from './document-realtime-push';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { TeamAccess } from './team-access';
import { TodoPageCleanup } from './todo-page-cleanup';
import { WorkspaceRead } from './workspace-read';

@Module({
  imports: [
    TypeOrmModule.forFeature([DocumentEntity]),
    CategoriesModule,
    TeamsModule,
    OpLogModule,
    ClientsModule.register([
      {
        name: AGENTS_CLIENT,
        ...mqttClientOptions('wiki-agents'),
      },
      {
        name: NOTIFY_CLIENT,
        ...mqttClientOptions('wiki-docs-notify'),
      },
    ]),
  ],
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    DocumentRealtimePush,
    TeamAccess,
    RagIndexNotify,
    TodoPageCleanup,
    WorkspaceRead,
  ],
  exports: [DocumentsService, DocumentRealtimePush, TeamAccess, WorkspaceRead, RagIndexNotify],
})
export class DocumentsModule {}
