import { randomUUID } from 'crypto';
import type { IndexPayload } from './payload';

const CHUNK_COLUMNS = [
  'id',
  'app_code',
  'author_id',
  'team_id',
  'visibility',
  'doc_id',
  'slug',
  'title',
  'source_type',
  'source_key',
  'chunk_index',
  'content',
  'embedding',
  'created_at',
  'updated_at',
  'heading_path',
  'source_block_id',
  'embedding_version',
  'indexed_at',
] as const;

const CHUNK_CAST: Partial<Record<(typeof CHUNK_COLUMNS)[number], string>> = {
  embedding: '::vector',
  heading_path: '::text[]',
};

export type PreparedChunk = {
  sourceType: string;
  sourceKey: string | null;
  chunkIndex: number;
  content: string;
  path: string[];
  blockId: string | null;
};

/** 列名和参数按同一份清单生成，避免占位符个数和列对不上。 */
export function chunkInsert(
  rows: Array<{ item: PreparedChunk; vec: number[] }>,
  input: IndexPayload,
  structured: boolean,
  now: Date,
): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const tuples = rows.map((row) => {
    const values: unknown[] = [
      randomUUID(),
      input.appCode,
      input.authorId,
      input.teamId,
      input.visibility,
      input.docId,
      input.slug,
      input.title,
      row.item.sourceType,
      row.item.sourceKey,
      row.item.chunkIndex,
      row.item.content,
      toVectorLiteral(row.vec),
      now,
      now,
      row.item.path.length ? row.item.path : null,
      row.item.blockId,
      structured ? 1 : 0,
      now,
    ];
    if (values.length !== CHUNK_COLUMNS.length) {
      throw new Error(`rag insert columns ${CHUNK_COLUMNS.length} != values ${values.length}`);
    }
    const base = params.length;
    params.push(...values);
    const placeholders = CHUNK_COLUMNS.map(
      (column, index) => `$${base + index + 1}${CHUNK_CAST[column] ?? ''}`,
    );
    return `(${placeholders.join(', ')})`;
  });
  return {
    sql: `INSERT INTO ag_rag_chunks (${CHUNK_COLUMNS.join(', ')}) VALUES ${tuples.join(', ')}`,
    params,
  };
}

export function toVectorLiteral(values: number[]): string {
  return `[${values.join(',')}]`;
}
