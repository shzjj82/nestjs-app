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
  const [teamIds, vector] = await Promise.all([
    mineOnly
      ? Promise.resolve([])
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
  input: { payload: unknown; query: string; topK?: number },
): Promise<AgentRagSource[]> {
  if (!deps.embedding.configured()) {
    return [];
  }
  try {
    const result = await searchChunks(deps, {
      ...asRecord(input.payload),
      query: input.query,
      topK: input.topK ?? 6,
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

function resolveMinScore(payload: Record<string, unknown>): number | null {
  const raw = payload.minScore;
  if (raw === undefined || raw === null || raw === '') {
    return ragMinScore();
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : ragMinScore();
}
