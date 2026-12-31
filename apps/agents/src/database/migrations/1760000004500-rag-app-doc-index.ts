import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 加速 read_article 补充附件文字（docExtrasForAgent）与按文档清理索引分块。 */
export class RagAppDocIndex1760000004500 implements MigrationInterface {
  name = 'RagAppDocIndex1760000004500';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ag_rag_chunks_app_doc
      ON ag_rag_chunks (app_code, doc_id, source_type)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_ag_rag_chunks_app_doc`);
  }
}
