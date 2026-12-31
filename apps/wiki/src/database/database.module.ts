import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { wikiDatabaseUrl } from '@app/common';
import { WIKI_ENTITIES } from '../entities';
import { WikiTeamId1760000001000 } from './migrations/1760000001000-wiki-team-id';
import { InitWikiSchema1760000000000 } from './migrations/1760000000000-init-wiki-schema';
import { WikiTeamsSchema1760000002000 } from './migrations/1760000002000-wiki-teams-schema';
import { WikiShares1760000003000 } from './migrations/1760000003000-wiki-shares';
import { WikiShareAuthor1760000004000 } from './migrations/1760000004000-wiki-share-author';
import { WikiShareChildren1760000005000 } from './migrations/1760000005000-wiki-share-children';
import { WikiShareFavorites1760000006000 } from './migrations/1760000006000-wiki-share-favorites';
import { WikiOpEvents1760000007000 } from './migrations/1760000007000-wiki-op-events';
import { WikiTeamIdDefault1760000008000 } from './migrations/1760000008000-wiki-team-id-default';
import { WikiUsage1760000009000 } from './migrations/1760000009000-wiki-usage';
import { DocQueryIndexes1760000010000 } from './migrations/1760000010000-doc-query-indexes';

const sync = process.env.TYPEORM_SYNC === 'true';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: wikiDatabaseUrl(),
      entities: WIKI_ENTITIES,
      synchronize: sync,
      migrationsRun: !sync,
      migrations: [
        InitWikiSchema1760000000000,
        WikiTeamId1760000001000,
        WikiTeamsSchema1760000002000,
        WikiShares1760000003000,
        WikiShareAuthor1760000004000,
        WikiShareChildren1760000005000,
        WikiShareFavorites1760000006000,
        WikiOpEvents1760000007000,
        WikiTeamIdDefault1760000008000,
        WikiUsage1760000009000,
        DocQueryIndexes1760000010000,
      ],
      logging: process.env.TYPEORM_LOGGING === 'true',
    }),
    TypeOrmModule.forFeature(WIKI_ENTITIES),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}
