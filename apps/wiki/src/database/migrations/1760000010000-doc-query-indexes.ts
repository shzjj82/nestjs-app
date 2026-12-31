import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 为工作区树排序、按作者查询、按团队查询补充合成索引。 */
export class DocQueryIndexes1760000010000 implements MigrationInterface {
  name = 'DocQueryIndexes1760000010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_doc_documents_app_parent_sort
      ON doc_documents (app_code, parent_id, tree_sort, created_at)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_doc_documents_app_author
      ON doc_documents (app_code, author_id)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_doc_documents_app_team
      ON doc_documents (app_code, team_id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_doc_documents_app_team`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_doc_documents_app_author`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_doc_documents_app_parent_sort`);
  }
}
