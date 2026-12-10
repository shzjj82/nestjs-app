import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 给 RAG 向量表补上结构化检索所需的列。
 *
 * 新增列都是「可空 / 有默认值」，旧数据不受影响，不需要重写历史行：
 *   heading_path      text[]              该块所属的标题路径（['第三章 薪酬','3.2 离职结算']）
 *   source_block_id   varchar(64)         Editor.js 的块 id，用来把命中结果锚回具体块
 *   embedding_version int                 向量版本：0=旧切分（无标题路径），1=结构化切分
 *   indexed_at        timestamptz         该向量写入时间，用来对账索引是否滞后
 *
 * 为什么用 embedding_version 而不是直接覆盖：
 *   标题路径进 embedding 文本后向量必然改变。混着存会让同一篇文档一半新向量
 *   一半旧向量，检索结果诡异地时好时坏。主流做法是「新版本重建 → 验证 → 切换」，
 *   这里用版本列实现同样的原子切换：重建完成后把 RAG_MIN_VERSION 指到 1，
 *   检索就只看新向量，随时可以改回去。
 */
export class RagChunkStructure1760000004300 implements MigrationInterface {
  name = 'RagChunkStructure1760000004300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ag_rag_chunks
        ADD COLUMN IF NOT EXISTS heading_path text[],
        ADD COLUMN IF NOT EXISTS source_block_id varchar(64),
        ADD COLUMN IF NOT EXISTS embedding_version int NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS indexed_at timestamptz
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ag_rag_chunks_app_version_idx
      ON ag_rag_chunks (app_code, embedding_version)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ag_rag_chunks_doc_version_idx
      ON ag_rag_chunks (doc_id, embedding_version)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ag_rag_chunks_doc_version_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS ag_rag_chunks_app_version_idx`);
    await queryRunner.query(`
      ALTER TABLE ag_rag_chunks
        DROP COLUMN IF EXISTS indexed_at,
        DROP COLUMN IF EXISTS embedding_version,
        DROP COLUMN IF EXISTS source_block_id,
        DROP COLUMN IF EXISTS heading_path
    `);
  }
}
