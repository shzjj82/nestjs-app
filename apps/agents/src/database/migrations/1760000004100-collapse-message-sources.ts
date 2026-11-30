import type { MigrationInterface, QueryRunner } from 'typeorm';
import { collapseWikiSources } from '@app/common';

/** 只跑一次：同一页面的多个片段收成一条来源，让引用序号落在 sources 里。 */
export class CollapseMessageSources1760000004100 implements MigrationInterface {
  name = 'CollapseMessageSources1760000004100';

  async up(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `
      SELECT id, sources
      FROM ag_messages
      WHERE role = 'assistant'
        AND sources IS NOT NULL
        AND jsonb_typeof(sources) = 'array'
        AND jsonb_array_length(sources) > 1
      `,
    )) as Array<{ id: string; sources: unknown }>;
    for (const row of rows) {
      const sources = parseSources(row.sources);
      const next = collapseWikiSources(sources);
      if (next.length === sources.length) {
        continue;
      }
      await queryRunner.query(`UPDATE ag_messages SET sources = $1::jsonb WHERE id = $2`, [
        JSON.stringify(next),
        row.id,
      ]);
    }
  }

  async down(): Promise<void> {
    // 收掉的重复片段无法还原。
  }
}

function parseSources(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value !== 'string') {
    return [];
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
