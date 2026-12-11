import { Logger } from '@nestjs/common';
import { asRecord, optionalString, requiredString } from '@app/common';
import { DataSource } from 'typeorm';
import { resolvePublicFileUrl } from './text/editorjs-text';

export async function deleteChunksByDocId(db: DataSource, docId: string): Promise<{ deleted: number }> {
  const result = await db.query(`DELETE FROM ag_rag_chunks WHERE doc_id = $1`, [docId]);
  const deleted = Number(Array.isArray(result) ? result[1] : 0);
  return { deleted: Number.isFinite(deleted) ? deleted : 0 };
}

export async function deleteChunksFromPayload(
  db: DataSource,
  payload: unknown,
): Promise<{ deleted: number }> {
  const data = asRecord(payload);
  const docId = requiredString(data.docId ?? data.id, 'docId');
  return deleteChunksByDocId(db, docId);
}

/** 按附件 URL / OSS key 删除对应向量（文档删附件或 upload 删对象时） */
export async function deleteChunksBySource(
  db: DataSource,
  logger: Logger,
  payload: unknown,
): Promise<{ deleted: number }> {
  const data = asRecord(payload);
  const refs = [
    optionalString(data.url),
    optionalString(data.key),
    optionalString(data.sourceKey),
    ...(Array.isArray(data.keys)
      ? data.keys.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : []),
  ].filter((item): item is string => Boolean(item));

  const expanded = new Set<string>();
  for (const ref of refs) {
    expanded.add(ref);
    const resolved = resolvePublicFileUrl(ref);
    if (resolved) {
      expanded.add(resolved);
    }
  }
  if (!expanded.size) {
    return { deleted: 0 };
  }

  const list = [...expanded];
  const result = await db.query(
    `
    DELETE FROM ag_rag_chunks
    WHERE source_key = ANY($1::text[])
       OR EXISTS (
         SELECT 1 FROM unnest($1::text[]) AS ref(val)
         WHERE source_key LIKE '%' || ref.val
       )
    `,
    [list],
  );
  const deleted = Number(Array.isArray(result) ? result[1] : 0);
  const count = Number.isFinite(deleted) ? deleted : 0;
  if (count > 0) {
    logger.log(`deleted chunks by source refs=${list.length} deleted=${count}`);
  }
  return { deleted: count };
}
