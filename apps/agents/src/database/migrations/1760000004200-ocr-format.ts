import type { MigrationInterface, QueryRunner } from 'typeorm';

const BODY = `只转写图片里的文字，用 Markdown 保留原有版式。
标题用 #、##、###。有序列表用 1. ，无序列表用 - 。表格用 Markdown 表格。引用用 > 。代码用围栏。需要强调的词语用 **加粗**。
不要解释，不要加「识别结果」之类的前言，不要把整篇再包进代码块。
看不清的地方留空，不要编造图片里没有的内容。`;

export class OcrFormat1760000004200 implements MigrationInterface {
  name = 'OcrFormat1760000004200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE ag_ocr_jobs ADD COLUMN IF NOT EXISTS format varchar(16) NOT NULL DEFAULT 'plain'`,
    );
    await queryRunner.query(
      `INSERT INTO ag_prompts (code, body) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING`,
      ['ocr.image.format', BODY],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM ag_prompts WHERE code = $1`, ['ocr.image.format']);
    await queryRunner.query(`ALTER TABLE ag_ocr_jobs DROP COLUMN IF EXISTS format`);
  }
}
