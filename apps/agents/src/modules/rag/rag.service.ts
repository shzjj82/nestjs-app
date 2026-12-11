import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { DataSource } from 'typeorm';
import {
  loadCachedTeamIds,
  MQTT_PATTERNS,
  readTeamIdsGeneration,
  REDIS,
  storeTeamIdsIfCurrent,
  WIKI_CLIENT,
  type AgentRagSource,
} from '@app/common';
import type Redis from 'ioredis';
import { asRecord, optionalString, requiredString, rpcFail } from '@app/common';
import { requireBizCode } from '../../support/biz-code';
import {
  ragMaxChunksPerDoc,
  ragMinScore,
  ragMinVersion,
  ragRecallFactor,
  ragStructuredIndex,
} from '../../ai/env';
import { extractAttachmentTexts } from './text/attachment-text';
import { chunkText } from './text/chunk';
import {
  editorJsAttachments,
  editorJsImages,
  editorJsToText,
  editorJsUnresolvedAttachments,
  resolvePublicFileUrl,
} from './text/editorjs-text';
import { editorJsBlocks } from './text/editorjs-blocks';
import { chunkStructuredBlocks } from './text/chunk-structured';
import { OcrService } from '../ocr/ocr.service';
import { locateForRagSource } from './text/rag-locate';
import { EmbeddingService } from './embedding.service';
import { RagPort, type ChatTodo } from './rag-port';
import {
  formatTodoIndexText,
  mergeRagTodos,
  ragTodoFromRecord,
  todosFromEditorJs,
  type RagTodo,
} from './text/todo-text';

type IndexPayload = {
  appCode: string;
  docId: string;
  slug: string;
  title: string;
  summary: string;
  body: unknown;
  authorId: string | null;
  teamId: string | null;
  visibility: 'private' | 'public';
};

@Injectable()
export class RagService extends RagPort implements OnModuleInit {
  private readonly logger = new Logger('AgentsRag');

  constructor(
    private readonly embedding: EmbeddingService,
    private readonly ocr: OcrService,
    @InjectDataSource() private readonly db: DataSource,
    @Inject(WIKI_CLIENT) private readonly wiki: ClientProxy,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    super();
  }

  async onModuleInit() {
    await this.wiki.connect();
  }

  status() {
    return {
      enabled: this.embedding.configured(),
      embeddingModel: this.embedding.model(),
      embeddingDim: this.embedding.dim(),
    };
  }

  async indexDocument(payload: unknown): Promise<{ chunks: number }> {
    const input = parseIndexPayload(payload);
    if (!this.embedding.configured()) {
      this.logger.warn(`skip index ${input.docId}: AI_NOT_CONFIGURED`);
      return { chunks: 0 };
    }

    // 可见性以 wiki 的判定为准：文档列表里「父私有 → 子树整棵隐藏」，
    // 只信 payload 里的 visibility 会把「父私有的 public 子页面」标成 public，
    // 检索时任何登录用户都能搜到别人的私有内容。拿不到就按不可见处理。
    const scope = await this.effectiveScope(input);
    input.authorId = scope.authorId;
    input.teamId = scope.teamId;
    input.visibility = scope.visibility === 'public' ? 'public' : 'private';

    const attachments = editorJsAttachments(input.body);
    const unresolved = editorJsUnresolvedAttachments(input.body);
    if (unresolved.length) {
      this.logger.warn(
        `doc ${input.docId} skip attachments without public url: ${unresolved.join(', ')}`,
      );
    }
    const localTodos = todosFromEditorJs(input.body);
    const [attachmentTexts, imageTexts, remoteTodos] = await Promise.all([
      extractAttachmentTexts(attachments, (images) => this.ocr.textsForEmbedded(images)),
      this.ocr.textsForIndex(editorJsImages(input.body)),
      this.pageTodos(input),
    ]);
    const todoText = formatTodoIndexText(mergeRagTodos(remoteTodos, localTodos));

    const structured = ragStructuredIndex();
    const maxChunks = ragMaxChunksPerDoc();
    const pieces: Array<{
      sourceType: string;
      sourceKey: string | null;
      text: string;
      path: string[];
      blockId: string | null;
      /** 已经切好，不用再切 */
      preChunked: boolean;
    }> = [];

    if (structured) {
      // 结构化路径：按 Editor.js 块边界切，保留标题路径，URL 不进向量
      for (const chunk of chunkStructuredBlocks(editorJsBlocks(input.body), {
        maxChunks,
      })) {
        pieces.push({
          sourceType: 'editorjs',
          sourceKey: null,
          text: chunk.content,
          path: chunk.path,
          blockId: chunk.blockId,
          preChunked: true,
        });
      }
    } else {
      const bodyText = editorJsToText(input.body, input.title, input.summary);
      if (bodyText) {
        pieces.push({
          sourceType: 'editorjs',
          sourceKey: null,
          text: bodyText,
          path: [],
          blockId: null,
          preChunked: false,
        });
      }
    }
    for (const file of attachmentTexts) {
      pieces.push({
        sourceType: file.ext,
        sourceKey: file.url,
        text: `【附件：${file.name}】\n${file.text}`,
        path: [],
        blockId: null,
        preChunked: false,
      });
    }
    for (const image of imageTexts) {
      pieces.push({
        sourceType: 'image',
        sourceKey: image.url,
        text: image.text,
        path: [],
        blockId: null,
        preChunked: false,
      });
    }
    if (todoText) {
      pieces.push({
        sourceType: 'todo',
        sourceKey: null,
        text: todoText,
        path: [],
        blockId: null,
        preChunked: false,
      });
    }

    const prepared: Array<{
      sourceType: string;
      sourceKey: string | null;
      chunkIndex: number;
      content: string;
      path: string[];
      blockId: string | null;
    }> = [];
    // chunkIndex 全局递增：旧实现里每个 piece 都从 0 开始，同一文档内会出现重复序号
    let chunkIndex = 0;
    for (const piece of pieces) {
      if (piece.preChunked) {
        prepared.push({
          sourceType: piece.sourceType,
          sourceKey: piece.sourceKey,
          chunkIndex: chunkIndex++,
          content: piece.text,
          path: piece.path,
          blockId: piece.blockId,
        });
        continue;
      }
      const chunks = chunkText(piece.text, { maxChunks });
      for (const content of chunks) {
        prepared.push({
          sourceType: piece.sourceType,
          sourceKey: piece.sourceKey,
          chunkIndex: chunkIndex++,
          content,
          path: piece.path,
          blockId: piece.blockId,
        });
      }
    }

    if (!prepared.length) {
      await this.deleteByDocId(input.docId);
      return { chunks: 0 };
    }

    // 标题路径前置进向量文本：让短块也带全局语境，同名小节不再混淆。
    // 路径本身不进 content，content 仍是给人看的原文。
    const embeddingTexts = prepared.map((item) =>
      item.path.length ? `${item.path.join(' › ')}\n${item.content}` : item.content,
    );

    // 先算向量，成功后再覆盖旧索引，避免 embedding 失败把库清空
    const vectors = await this.embedding.embed(embeddingTexts);
    await this.deleteByDocId(input.docId);
    const now = new Date();
    const rows: Array<{ item: (typeof prepared)[number]; vec: number[] }> = [];
    for (let i = 0; i < prepared.length; i += 1) {
      const item = prepared[i]!;
      const vec = vectors[i];
      if (vec) {
        rows.push({ item, vec });
      }
    }
    if (rows.length) {
      const { sql, params } = chunkInsert(rows, input, structured, now);
      await this.db.query(sql, params);
    }
    this.logger.log(
      `indexed doc ${input.docId} chunks=${prepared.length} version=${structured ? 1 : 0}`,
    );
    return { chunks: prepared.length };
  }

  async deleteByDocId(docId: string): Promise<{ deleted: number }> {
    const result = await this.db.query(`DELETE FROM ag_rag_chunks WHERE doc_id = $1`, [docId]);
    const deleted = Number(Array.isArray(result) ? result[1] : 0);
    return { deleted: Number.isFinite(deleted) ? deleted : 0 };
  }

  async deleteFromPayload(payload: unknown): Promise<{ deleted: number }> {
    const data = asRecord(payload);
    const docId = requiredString(data.docId ?? data.id, 'docId');
    return this.deleteByDocId(docId);
  }

  /** 按附件 URL / OSS key 删除对应向量（文档删附件或 upload 删对象时） */
  async deleteBySource(payload: unknown): Promise<{ deleted: number }> {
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
      const resolved = resolveSourceUrl(ref);
      if (resolved) {
        expanded.add(resolved);
      }
    }
    if (!expanded.size) {
      return { deleted: 0 };
    }

    const list = [...expanded];
    const result = await this.db.query(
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
      this.logger.log(`deleted chunks by source refs=${list.length} deleted=${count}`);
    }
    return { deleted: count };
  }

  async search(payload: unknown): Promise<{ items: AgentRagSource[] }> {
    if (!this.embedding.configured()) {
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
    // 分数下限：未配置时不启用过滤，行为与原来完全一致。
    // 启用后先多召回再筛，避免「HNSW 取 topK → 再按分数过滤」把正确片段挡在门外。
    const minScore = resolveMinScore(data);
    const minVersion = ragMinVersion();
    const recallK =
      minScore === null ? topK : Math.min(100, topK * ragRecallFactor());
    const [teamIds, vector] = await Promise.all([
      mineOnly
        ? Promise.resolve([])
        : this.readableTeamIds({
            accountId,
            appCode,
            bizCode: appCode,
          }),
      this.embedding.embedOne(query),
    ]);
    const params: unknown[] = [
      toVectorLiteral(vector),
      appCode,
      accountId,
      recallK,
      minVersion,
    ];
    let visibilitySql: string;
    if (mineOnly) {
      visibilitySql = `author_id = $3`;
    } else if (teamIds.length) {
      params.push(teamIds);
      visibilitySql = `(visibility = 'public' OR author_id = $3 OR team_id = ANY($6::uuid[]))`;
    } else {
      visibilitySql = `(visibility = 'public' OR author_id = $3)`;
    }
    // 向量版本闸门：结构化索引重建完成后，把 RAG_MIN_VERSION 指到 1 即可让旧向量下线；
    // 改回 0 立刻回到旧行为（这是「重建 → 验证 → 原子切换」的落点）。
    // 这条条件必须恒定存在 —— 否则 $5 不出现在 SQL 里，参数个数就对不上。
    const versionSql = `AND embedding_version >= $5`;

    const rows = (await this.db.query(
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
        ${versionSql}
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
      minScore === null
        ? rows
        : rows.filter((row) => Number(row.score) >= minScore).slice(0, topK);

    return {
      items: picked.map((row) => {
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
      }),
    };
  }

  async searchForChat(input: {
    payload: unknown;
    query: string;
    topK?: number;
  }): Promise<AgentRagSource[]> {
    if (!this.embedding.configured()) {
      return [];
    }
    try {
      const result = await this.search({
        ...asRecord(input.payload),
        query: input.query,
        topK: input.topK ?? 6,
      });
      return result.items;
    } catch (err) {
      this.logger.warn(
        `chat rag search failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  async listTodosForChat(input: {
    payload: unknown;
    status: string;
  }): Promise<{ available: boolean; items: ChatTodo[] }> {
    try {
      const raw = await lastValueFrom(
        this.wiki
          .send<{ items?: unknown[] }>(MQTT_PATTERNS.WIKI_TODO_LIST, {
            ...asRecord(input.payload),
            status: input.status,
            page: 1,
            pageSize: 30,
          })
          .pipe(timeout(4000)),
      );
      const items = (raw?.items ?? [])
        .map((item) => ragTodoFromRecord(item))
        .filter((item): item is ChatTodo => Boolean(item));
      return { available: true, items };
    } catch (err) {
      this.logger.warn(
        `chat todos unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { available: false, items: [] };
    }
  }

  /**
   * 向 wiki 问这篇文档在检索里的有效可见范围。
   * wiki 是判定的唯一来源（列表与索引必须一致）；问不到就按不可见处理 ——
   * 宁可搜不到，也不能把别人的私有内容暴露出去。
   */
  private async effectiveScope(input: IndexPayload): Promise<{
    visibility: string;
    authorId: string | null;
    teamId: string | null;
  }> {
    try {
      const raw = await lastValueFrom(
        this.wiki
          .send(MQTT_PATTERNS.WIKI_POST_EFFECTIVE_SCOPE, {
            docId: input.docId,
            _bizCode: input.appCode,
          })
          .pipe(timeout(8000)),
      );
      const data = asRecord(raw);
      const visibility = data.visibility === 'public' ? 'public' : 'private';
      return {
        visibility,
        authorId: optionalString(data.authorId) ?? null,
        teamId: optionalString(data.teamId) ?? null,
      };
    } catch (err) {
      this.logger.warn(
        `effective scope unavailable for ${input.docId}, treat as private: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        visibility: 'private',
        authorId: input.authorId,
        teamId: input.teamId,
      };
    }
  }

  /** 页面上已同步的待办。失败时只索引正文里还没同步的条目。 */
  private async pageTodos(input: IndexPayload): Promise<RagTodo[]> {
    if (input.appCode !== 'wiki') {
      return [];
    }
    try {
      const raw = await lastValueFrom(
        this.wiki
          .send<{ items?: unknown[] }>(MQTT_PATTERNS.WIKI_TODOS_FOR_INDEX, {
            pageId: input.docId,
            _bizCode: input.appCode,
          })
          .pipe(timeout(8000)),
      );
      return (raw?.items ?? [])
        .map((item) => ragTodoFromRecord(item))
        .filter((item): item is RagTodo => Boolean(item));
    } catch (err) {
      this.logger.warn(
        `page todos unavailable for ${input.docId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async readableTeamIds(input: {
    accountId: string;
    appCode: string;
    bizCode: string;
  }): Promise<string[]> {
    const cached = await loadCachedTeamIds(this.redis, input);
    if (cached !== null) {
      return cached;
    }
    const seenGen = await readTeamIdsGeneration(this.redis, input);
    try {
      const raw = await lastValueFrom(
        this.wiki
          .send<{ items?: Array<{ teamId?: string }> }>(
            MQTT_PATTERNS.WIKI_TEAM_MEMBERSHIPS,
            input,
          )
          .pipe(timeout(8000)),
      );
      const ids = (raw?.items ?? [])
        .map((item) => optionalString(item.teamId))
        .filter((id): id is string => Boolean(id));
      await storeTeamIdsIfCurrent(this.redis, input, ids, seenGen);
      return ids;
    } catch {
      return [];
    }
  }
}

function attachmentName(content: string): string | undefined {
  const match = /^【附件：([^】]+)】/.exec(content.trim());
  const name = match?.[1]?.trim();
  return name || undefined;
}

function parseIndexPayload(payload: unknown): IndexPayload {
  const data = asRecord(payload);
  const visibility = data.visibility === 'public' ? 'public' : 'private';
  return {
    appCode: requiredString(data.appCode ?? data._bizCode ?? data._appCode, 'appCode'),
    docId: requiredString(data.docId ?? data.id, 'docId'),
    slug: optionalString(data.slug) ?? '',
    title: optionalString(data.title) ?? '',
    summary: optionalString(data.summary) ?? '',
    body: data.body ?? { blocks: [] },
    authorId: optionalString(data.authorId) ?? null,
    teamId: optionalString(data.teamId) ?? null,
    visibility,
  };
}

function sessionAccountId(payload: unknown): string | undefined {
  return optionalString(asRecord(asRecord(payload)._session).accountId);
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(n)));
}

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

/** 列名和参数按同一份清单生成，避免占位符个数和列对不上。 */
function chunkInsert(
  rows: Array<{
    item: {
      sourceType: string;
      sourceKey: string | null;
      chunkIndex: number;
      content: string;
      path: string[];
      blockId: string | null;
    };
    vec: number[];
  }>,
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

function toVectorLiteral(values: number[]): string {
  return `[${values.join(',')}]`;
}

/**
 * 分数下限：请求里显式给了就用请求的，否则用配置 RAG_MIN_SCORE。
 * 两处都没有 → 返回 null，表示不做分数过滤（保持原有行为）。
 */
function resolveMinScore(payload: Record<string, unknown>): number | null {
  const raw = payload.minScore;
  if (raw === undefined || raw === null || raw === '') {
    return ragMinScore();
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : ragMinScore();
}

function resolveSourceUrl(ref: string): string {
  return resolvePublicFileUrl(ref);
}
