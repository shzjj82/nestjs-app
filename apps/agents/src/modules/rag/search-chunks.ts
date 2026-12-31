import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { asRecord, requiredString, rpcFail, type AgentRagSource } from '@app/common';
import type Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { ragMinScore, ragMinVersion, ragRecallFactor } from '../../ai/env';
import { requireBizCode } from '../../support/biz-code';
import { toVectorLiteral } from './chunk-insert';
import { EmbeddingService } from './embedding.service';
import { clampInt, sessionAccountId } from './payload';
import { locateForRagSource } from './text/rag-locate';
import { readableTeamIds } from './wiki-scope';

export async function searchChunks(
  deps: {
    embedding: EmbeddingService;
    db: DataSource;
    wiki: ClientProxy;
    redis: Redis;
  },
  payload: unknown,
): Promise<{ items: AgentRagSource[] }> {
  if (!deps.embedding.configured()) {
    rpcFail(503, 'AI_NOT_CONFIGURED');
  }
  const appCode = requireBizCode(payload);
  const accountId = sessionAccountId(payload);
  if (!accountId) {
    rpcFail(401, '请使用账户登录后再检索');
  }
  const data = asRecord(payload);
  const query = requiredString(data.query, 'query').slice(0, 2000);
  const topK = clampInt(data.topK, 1, 20, 6);
  const mineOnly = data.mineOnly === true;
  const minScore = resolveMinScore(data);
  const recallK = minScore === null ? topK : Math.min(100, topK * ragRecallFactor());
  const presetTeamIds = Array.isArray(data._teamIds)
    ? data._teamIds.filter((item): item is string => typeof item === 'string' && Boolean(item))
    : null;
  const [teamIds, vector] = await Promise.all([
    mineOnly
      ? Promise.resolve([])
      : presetTeamIds
        ? Promise.resolve(presetTeamIds)
        : readableTeamIds(deps.wiki, deps.redis, { accountId, appCode, bizCode: appCode }),
    deps.embedding.embedOne(query),
  ]);
  const params: unknown[] = [toVectorLiteral(vector), appCode, accountId, recallK, ragMinVersion()];
  let visibilitySql: string;
  if (mineOnly) {
    visibilitySql = `author_id = $3`;
  } else if (teamIds.length) {
    params.push(teamIds);
    visibilitySql = `(visibility = 'public' OR author_id = $3 OR team_id = ANY($6::uuid[]))`;
  } else {
    visibilitySql = `(visibility = 'public' OR author_id = $3)`;
  }

  const rows = (await deps.db.query(
    `
    SELECT
      doc_id AS "docId",
      title,
      slug,
      chunk_index AS "chunkIndex",
      content,
      source_type AS "sourceType",
      source_key AS "sourceKey",
      heading_path AS "headingPath",
      1 - (embedding <=> $1::vector) AS score
    FROM ag_rag_chunks
    WHERE app_code = $2
      AND ${visibilitySql}
      AND embedding_version >= $5
    ORDER BY embedding <=> $1::vector
    LIMIT $4
    `,
    params,
  )) as Array<{
    docId: string;
    title: string;
    slug: string;
    chunkIndex: number;
    content: string;
    sourceType: string;
    sourceKey: string | null;
    headingPath: string[] | null;
    score: number;
  }>;

  const picked =
    minScore === null ? rows : rows.filter((row) => Number(row.score) >= minScore).slice(0, topK);

  return {
    items: picked.map((row) => toSource(row)),
  };
}

export async function searchChunksForChat(
  deps: {
    logger: Logger;
    embedding: EmbeddingService;
    db: DataSource;
    wiki: ClientProxy;
    redis: Redis;
  },
  input: { payload: unknown; query: string; topK?: number; disableMinScore?: boolean },
): Promise<AgentRagSource[]> {
  if (!deps.embedding.configured()) {
    return [];
  }
  try {
    const result = await searchChunks(deps, {
      ...asRecord(input.payload),
      query: input.query,
      topK: input.topK ?? 6,
      ...(input.disableMinScore ? { disableMinScore: true } : {}),
    });
    return result.items;
  } catch (err) {
    deps.logger.warn(`chat rag search failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

function toSource(row: {
  docId: string;
  title: string;
  slug: string;
  chunkIndex: number;
  content: string;
  sourceType: string;
  sourceKey: string | null;
  headingPath: string[] | null;
  score: number;
}): AgentRagSource {
  const content = String(row.content ?? '').slice(0, 2000);
  const sourceType = row.sourceType ?? 'editorjs';
  const sourceKey = row.sourceKey?.trim() || undefined;
  const sourceName = attachmentName(content);
  const locate = locateForRagSource({ docId: row.docId, content });
  const headingPath = Array.isArray(row.headingPath)
    ? row.headingPath.filter((item): item is string => Boolean(item))
    : [];
  return {
    docId: row.docId,
    title: row.title ?? '',
    slug: row.slug ?? '',
    chunkIndex: Number(row.chunkIndex) || 0,
    content,
    score: Number(row.score) || 0,
    sourceType,
    ...(sourceKey ? { sourceKey } : {}),
    ...(sourceName ? { sourceName } : {}),
    ...(sourceType === 'image' && sourceKey ? { imageUrl: sourceKey } : {}),
    ...(headingPath.length ? { headingPath } : {}),
    ...(locate ? { locate } : {}),
  };
}

function attachmentName(content: string): string | undefined {
  const match = /^【附件：([^】]+)】/.exec(content.trim());
  const name = match?.[1]?.trim();
  return name || undefined;
}

/** 深度问答检索：不按分数丢掉片段，交给模型判断。同时补标题关键词命中。 */
export async function searchDocsForAgent(
  deps: {
    logger: Logger;
    embedding: EmbeddingService;
    db: DataSource;
    wiki: ClientProxy;
    redis: Redis;
  },
  input: { payload: unknown; query: string; limit?: number },
): Promise<AgentRagSource[]> {
  const query = input.query.trim().slice(0, 2000);
  if (!query) {
    return [];
  }
  const limit = Math.min(50, Math.max(1, Math.floor(input.limit ?? 10)));
  const accountId = sessionAccountId(input.payload);
  let sharedTeamIds: string[] | undefined;
  if (accountId) {
    try {
      const appCode = requireBizCode(input.payload);
      sharedTeamIds = await readableTeamIds(deps.wiki, deps.redis, {
        accountId,
        appCode,
        bizCode: appCode,
      });
    } catch {
      sharedTeamIds = undefined;
    }
  }
  const sharedPayload = sharedTeamIds
    ? { ...asRecord(input.payload), _teamIds: sharedTeamIds }
    : input.payload;
  const [vectorHits, titleHits] = await Promise.all([
    deps.embedding.configured()
      ? searchChunksForChat(deps, {
          payload: sharedPayload,
          query,
          topK: Math.min(20, limit),
          disableMinScore: true,
        })
      : Promise.resolve([]),
    searchTitlesForAgent(deps, input.payload, query, sharedTeamIds),
  ]);
  const seen = new Set<string>();
  const out: AgentRagSource[] = [];
  for (const item of [...titleHits, ...vectorHits]) {
    const key = `${item.docId}:${item.chunkIndex}:${item.sourceType}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(item);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

async function searchTitlesForAgent(
  deps: { db: DataSource; wiki: ClientProxy; redis: Redis; logger: Logger },
  payload: unknown,
  query: string,
  presetTeamIds?: string[],
): Promise<AgentRagSource[]> {
  try {
    const appCode = requireBizCode(payload);
    const accountId = sessionAccountId(payload);
    if (!accountId) {
      return [];
    }
    const teamIds =
      presetTeamIds ??
      (await readableTeamIds(deps.wiki, deps.redis, {
        accountId,
        appCode,
        bizCode: appCode,
      }));
    const params: unknown[] = [appCode, accountId, `%${query.replace(/[%_]/g, '')}%`, ragMinVersion()];
    let visibilitySql = `(visibility = 'public' OR author_id = $2)`;
    if (teamIds.length) {
      params.push(teamIds);
      visibilitySql = `(visibility = 'public' OR author_id = $2 OR team_id = ANY($5::uuid[]))`;
    }
    const rows = (await deps.db.query(
      `
      SELECT DISTINCT ON (doc_id)
        doc_id AS "docId",
        title,
        slug,
        chunk_index AS "chunkIndex",
        content,
        source_type AS "sourceType",
        source_key AS "sourceKey",
        heading_path AS "headingPath"
      FROM ag_rag_chunks
      WHERE app_code = $1
        AND ${visibilitySql}
        AND embedding_version >= $4
        AND title ILIKE $3
      ORDER BY doc_id, chunk_index
      LIMIT 6
      `,
      params,
    )) as Array<{
      docId: string;
      title: string;
      slug: string;
      chunkIndex: number;
      content: string;
      sourceType: string;
      sourceKey: string | null;
      headingPath: string[] | null;
    }>;
    return rows.map((row) => toSource({ ...row, score: 1 }));
  } catch (err) {
    deps.logger.warn(`agent title search failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** 一篇文章索引里的附件和图片文字，供读全文时补充。 */
export async function docExtrasForAgent(
  db: DataSource,
  input: { appCode: string; docId: string },
): Promise<string> {
  const rows = (await db.query(
    `
    SELECT content, source_type AS "sourceType"
    FROM ag_rag_chunks
    WHERE app_code = $1 AND doc_id = $2 AND source_type <> 'editorjs'
    ORDER BY chunk_index
    LIMIT 12
    `,
    [input.appCode, input.docId],
  )) as Array<{ content: string; sourceType: string }>;
  return rows
    .map((row) => String(row.content ?? '').trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 12000);
}

function resolveMinScore(payload: Record<string, unknown>): number | null {
  if (payload.disableMinScore === true) {
    return null;
  }
  const raw = payload.minScore;
  if (raw === undefined || raw === null || raw === '') {
    return ragMinScore();
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : ragMinScore();
}
