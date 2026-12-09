import type { MigrationInterface, QueryRunner } from 'typeorm';

export class WikiUsage1760000009000 implements MigrationInterface {
  name = 'WikiUsage1760000009000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS wiki_storage_objects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id varchar(64) NOT NULL,
        object_key varchar(512) NOT NULL,
        name varchar(200) NOT NULL,
        size bigint NOT NULL,
        content_type varchar(200) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_wiki_storage_object_key UNIQUE (object_key)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ix_wiki_storage_account_created
      ON wiki_storage_objects (account_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS wiki_token_usages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id varchar(64) NOT NULL,
        source varchar(16) NOT NULL,
        prompt_tokens int NOT NULL DEFAULT 0,
        completion_tokens int NOT NULL DEFAULT 0,
        total_tokens int NOT NULL DEFAULT 0,
        dedupe_key varchar(80),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_wiki_token_dedupe UNIQUE (dedupe_key)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ix_wiki_token_account_created
      ON wiki_token_usages (account_id, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ix_wiki_token_account_created`);
    await queryRunner.query(`DROP TABLE IF EXISTS wiki_token_usages`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_wiki_storage_account_created`);
    await queryRunner.query(`DROP TABLE IF EXISTS wiki_storage_objects`);
  }
}
