import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AGENTS_CLIENT, RagIndexNotify, WIKI_CLIENT, mqttClientOptions } from '@app/common';
import { CategoriesModule } from '../categories/categories.module';
import { DocumentEntity } from '../../entities';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { TeamAccess } from './team-access';

@Module({
  imports: [
    TypeOrmModule.forFeature([DocumentEntity]),
    CategoriesModule,
    ClientsModule.register([
      {
        name: WIKI_CLIENT,
        ...mqttClientOptions('docs-wiki'),
      },
      {
        name: AGENTS_CLIENT,
        ...mqttClientOptions('docs-agents'),
      },
    ]),
  ],
  controllers: [DocumentsController],
  providers: [DocumentsService, TeamAccess, RagIndexNotify],
  exports: [DocumentsService],
})
export class DocumentsModule {}
