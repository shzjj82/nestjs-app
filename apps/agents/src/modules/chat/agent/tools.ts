import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { asRecord, MQTT_PATTERNS, type AgentRagSource } from '@app/common';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { editorJsToMarkdown } from '../../rag/text/editorjs-text';
import type { RagService } from '../../rag/rag.service';
import { requireBizCode } from '../../../support/biz-code';

/**
 * 深度问答内置的 wiki-agent 只读工具。
 * 名字和参数与 apps/editor/scripts/lib/wiki-mcp.mjs 保持一致，不接 DeepSeek 联网工具。
 */
export const AGENT_TOOLS = [
  tool(
    'search_articles',
    '按标题和正文检索已有文章，返回命中片段。回答知识库问题、查找某段内容时先用这个，再用 read_article 读全文。',
    {
      query: { type: 'string', description: '要查找的关键词或问题' },
      limit: { type: 'integer', description: '最多返回多少篇，默认 8' },
    },
    ['query'],
  ),
  tool(
    'list_articles',
    '列出当前账号的文章，可按标题筛选，也可只列某一页的直接子页面。按正文查找请用 search_articles。',
    {
      query: { type: 'string', description: '标题关键词' },
      parent_id: { type: 'string', description: '只列出这篇文章下面的直接子页面' },
      limit: { type: 'integer', description: '最多返回多少篇，默认 100' },
    },
    [],
  ),
  tool(
    'read_article',
    '以 Markdown 正文读取一篇文章，并返回父页面和直接子页面。长文可用 offset 分段续读。',
    {
      id: { type: 'string', description: '文章 id，可用 list_articles 或 search_articles 查到' },
      offset: { type: 'integer', description: '从第几个字符开始读，默认 0。长文续读时使用' },
    },
    ['id'],
  ),
] as const;

export const SERVER_TOOL_NAMES = new Set<string>(
  AGENT_TOOLS.map((item) => item.function.name),
);

export type DocListItem = {
  id: string;
  title: string;
  parentId: string | null;
};

export type AgentToolContext = {
  payload: unknown;
  question: string;
  sources: AgentRagSource[];
  cache: Map<string, string>;
  metaCache?: Map<string, { label: string; pageId?: string }>;
  docsCache?: Promise<DocListItem[]>;
};

export type AgentToolOutcome = {
  ok: boolean;
  text: string;
  label: string;
  pageId?: string;
};

const READ_PAGE = 8000;
const UUID_RE = /^[0-9a-f-]{36}$/i;

export function toolRunningInfo(
  name: string,
  rawArgs: string,
): { label: string; pageId?: string } {
  try {
    const args = rawArgs.trim()
      ? (JSON.parse(rawArgs) as Record<string, unknown>)
      : {};
    if (name === 'search_articles') {
      return { label: textArg(args.query) || '搜索文章' };
    }
    if (name === 'list_articles') {
      return {
        label: textArg(args.query) || textArg(args.parent_id) || textArg(args.parentId) || '全部文章',
      };
    }
    if (name === 'read_article') {
      const id = textArg(args.id);
      return {
        label: id || '读取文章',
        ...(UUID_RE.test(id) ? { pageId: id } : {}),
      };
    }
    const id = textArg(args.id);
    const label = textArg(args.title) || textArg(args.query) || id || name;
    return {
      label: label.slice(0, 80),
      ...(UUID_RE.test(id) ? { pageId: id } : {}),
    };
  } catch {
    return { label: name };
  }
}

export async function runAgentTool(
  deps: { rag: RagService; logger: Logger },
  ctx: AgentToolContext,
  name: string,
  rawArgs: string,
): Promise<AgentToolOutcome> {
  const cacheKey = `${name}:${rawArgs}`;
  const cached = ctx.cache.get(cacheKey);
  if (cached) {
    const meta = ctx.metaCache?.get(cacheKey);
    const info = toolRunningInfo(name, rawArgs);
    return {
      ok: true,
      text: cached,
      label: meta?.label || info.label,
      ...(meta?.pageId || info.pageId ? { pageId: meta?.pageId || info.pageId } : {}),
    };
  }
  let args: Record<string, unknown> = {};
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
  } catch {
    return { ok: false, text: '参数不是合法 JSON。', label: name };
  }
  try {
    const outcome = await dispatch(deps, ctx, name, args);
    if (outcome.ok) {
      ctx.cache.set(cacheKey, outcome.text);
      if (!ctx.metaCache) {
        ctx.metaCache = new Map();
      }
      ctx.metaCache.set(cacheKey, {
        label: outcome.label,
        ...(outcome.pageId ? { pageId: outcome.pageId } : {}),
      });
    }
    return outcome;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.logger.warn(`agent tool ${name} failed: ${message}`);
    const info = toolRunningInfo(name, rawArgs);
    return {
      ok: false,
      text: `这次调用失败：${message.slice(0, 200)}`,
      label: info.label,
      ...(info.pageId ? { pageId: info.pageId } : {}),
    };
  }
}

async function dispatch(
  deps: { rag: RagService; logger: Logger },
  ctx: AgentToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  if (name === 'search_articles') {
    const query = textArg(args.query);
    if (!query) {
      return fail('search_articles 需要 query');
    }
    const limit = clampInt(args.limit, 8, 1, 50);
    const hits = await deps.rag.searchDocsForAgent({ payload: ctx.payload, query, limit });
    rememberSources(ctx, hits);
    if (!hits.length) {
      return { ok: true, text: '没有搜到相关片段。可以换一个说法，或用 list_articles 看有哪些文章。', label: query };
    }
    const text = hits
      .map((item, index) => {
        const kind = item.sourceType || 'editorjs';
        return `[${index + 1}] id=${item.docId} 《${item.title || item.slug}》 类型=${kind} 相关度=${item.score.toFixed(2)}\n${item.content.slice(0, 1200)}`;
      })
      .join('\n\n');
    return { ok: true, text, label: query };
  }
  if (name === 'list_articles') {
    const posts = await listDocs(deps.rag.wikiClient(), ctx);
    const query = textArg(args.query).toLowerCase();
    const parentId = textArg(args.parent_id) || textArg(args.parentId);
    const limit = clampInt(args.limit, 100, 1, 500);
    const filtered = posts.filter((item) => {
      if (parentId && item.parentId !== parentId) {
        return false;
      }
      if (query && !item.title.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
    const lines = filtered.slice(0, limit).map((item) => {
      const parent = item.parentId ? ` 父页面=${item.parentId}` : '';
      return `- ${item.id} 《${item.title}》${parent}`;
    });
    return {
      ok: true,
      text: filtered.length
        ? `共 ${filtered.length} 篇，下面最多列出 ${limit} 篇：\n${lines.join('\n')}`
        : '没有符合条件的文章。',
      label: query || parentId || '全部文章',
    };
  }
  if (name === 'read_article') {
    const id = textArg(args.id);
    if (!UUID_RE.test(id)) {
      return fail('read_article 需要合法的文章 id');
    }
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
    const [detail, extras, allDocs] = await Promise.all([
      readDoc(deps.rag.wikiClient(), ctx.payload, id),
      deps.rag.docExtrasForAgent({
        appCode: requireBizCode(ctx.payload),
        docId: id,
      }),
      listDocs(deps.rag.wikiClient(), ctx).catch(() => []),
    ]);
    const body = editorJsToMarkdown(detail.post.body, detail.post.title, detail.post.summary);
    const full = [body, extras ? `【附件和图片文字】\n${extras}` : ''].filter(Boolean).join('\n\n');
    const slice = full.slice(offset, offset + READ_PAGE);
    const next = offset + READ_PAGE < full.length ? offset + READ_PAGE : null;
    const parent = detail.ancestors.at(-1);
    const children = allDocs
      .filter((item) => item.parentId === id)
      .slice(0, 30)
      .map((item) => `《${item.title}》 ${item.id}`);
    rememberSources(ctx, [
      {
        docId: id,
        title: detail.post.title,
        slug: detail.post.slug,
        chunkIndex: 0,
        content: slice.slice(0, 500),
        score: 1,
        sourceType: 'editorjs',
      },
    ]);
    return {
      ok: true,
      label: detail.post.title || id,
      pageId: id,
      text: [
        `标题：${detail.post.title}`,
        parent ? `父页面：${parent.title} ${parent.id}` : '',
        children.length ? `子页面：\n${children.join('\n')}` : '',
        `正文 ${offset}-${offset + slice.length} / ${full.length}`,
        slice || '（这一段是空的）',
        next == null ? '已经读到结尾。' : `还有后续，下次 offset=${next}`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  return fail(`没有这个工具：${name}`);
}

function rememberSources(ctx: AgentToolContext, hits: AgentRagSource[]) {
  for (const hit of hits) {
    if (!ctx.sources.some((item) => item.docId === hit.docId && item.chunkIndex === hit.chunkIndex)) {
      ctx.sources.push(hit);
    }
  }
}

async function listDocs(wiki: ClientProxy, ctx: AgentToolContext): Promise<DocListItem[]> {
  if (!ctx.docsCache) {
    ctx.docsCache = lastValueFrom(
      wiki
        .send<{ posts?: unknown[] }>(MQTT_PATTERNS.WIKI_POST_FIND_ALL, {
          ...sessionPayload(ctx.payload),
          scope: 'mine',
        })
        .pipe(timeout(8000)),
    )
      .then((raw) =>
        (raw?.posts ?? [])
          .map((item) => {
            const row = asRecord(item);
            return {
              id: String(row.id ?? ''),
              title: String(row.title ?? ''),
              parentId: typeof row.parentId === 'string' ? row.parentId : null,
            };
          })
          .filter((item) => item.id),
      )
      .catch((err) => {
        ctx.docsCache = undefined;
        throw err;
      });
  }
  return ctx.docsCache;
}

async function readDoc(wiki: ClientProxy, payload: unknown, id: string) {
  const raw = await lastValueFrom(
    wiki
      .send<{ post?: Record<string, unknown>; ancestors?: unknown[] }>(MQTT_PATTERNS.WIKI_POST_FIND_ID, {
        ...sessionPayload(payload),
        id,
      })
      .pipe(timeout(8000)),
  );
  const post = asRecord(raw?.post);
  if (!post.id) {
    throw new Error('文章不存在或没有权限');
  }
  const ancestors = (raw?.ancestors ?? []).map((item) => {
    const row = asRecord(item);
    return { id: String(row.id ?? ''), title: String(row.title ?? '') };
  });
  return {
    post: {
      title: String(post.title ?? ''),
      slug: String(post.slug ?? ''),
      summary: String(post.summary ?? ''),
      body: post.body,
    },
    ancestors,
  };
}

/** 只把登录身份、业务码和应用码交给 wiki，不转发客户端带来的其它下划线字段。 */
export function sessionPayload(payload: unknown): Record<string, unknown> {
  const data = asRecord(payload);
  const appCode = typeof data._appCode === 'string' ? data._appCode.trim() : '';
  return {
    _session: data._session,
    _bizCode: data._bizCode,
    ...(appCode ? { _appCode: appCode } : {}),
  };
}

function tool(
  name: string,
  description: string,
  properties: Record<string, { type: string; description: string }>,
  required: string[],
) {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties, required },
    },
  };
}

function textArg(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 2000) : '';
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, n));
}

function fail(text: string): AgentToolOutcome {
  return { ok: false, text, label: text };
}
