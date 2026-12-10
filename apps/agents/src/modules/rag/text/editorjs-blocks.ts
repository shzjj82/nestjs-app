/**
 * Editor.js 正文 → 结构化块列表（带标题路径，URL 不进向量文本）。
 *
 * 为什么要这个：
 *   原来 `editorJsToText` 把整个文档拍平成一行行文本再切，于是
 *     - header 的 level 被丢掉，「第三章」和「3.2」在向量里完全等价；
 *     - 嵌套列表被拍平成并列的 `-`；
 *     - 附件/图片/链接的 URL 被拼进 embedding 文本，纯稀释语义；
 *     - 代码块和表格会被按行切开，结构就废了。
 *   块级编辑器的问题恰恰是反过来的：**blocks[] 本身就是作者设计好的语义边界**，
 *   主流做法（Unstructured by_title / MarkdownHeaderTextSplitter / HierarchicalNodeParser）
 *   都是「按结构切」+「每块带标题路径」。
 *
 * 这里只做提取，不做切分；切分见 chunk-structured.ts。
 *
 * 标题路径示例：文档「员工手册」里的
 *   header(level 1) 第三章 薪酬
 *     header(level 2) 3.2 离职结算
 *       paragraph 离职员工年假按……
 * 上面 paragraph 的 path = ['第三章 薪酬', '3.2 离职结算']。
 */
import { formatLabeledTable } from './table-text';
import { resolvePublicFileUrl } from './editorjs-text';

export type StructuredBlockKind =
  | 'text'
  | 'table'
  | 'code'
  | 'image'
  | 'file'
  | 'link'
  | 'pageLink';

export type StructuredBlock = {
  /** Editor.js 的 block id（短 hash），用于把检索结果精确锚回某个块 */
  blockId: string | null;
  /** 进 embedding 的文本：不含 URL、不含标题路径 */
  text: string;
  /** 展示/引用用的原文（附件与链接含地址） */
  raw: string;
  /** 所属标题路径，由 header.level 维护 */
  path: string[];
  /** 表格与代码块是不可分割的原子，不允许按行切开 */
  atomic: boolean;
  kind: StructuredBlockKind;
  /** 附件/图片/链接的公开地址，存字段不进向量 */
  sourceKey: string | null;
};

type RawBlock = {
  id?: string;
  type: string;
  data: Record<string, unknown>;
};

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
const ATTACH_BLOCK_TYPES = new Set(['attaches', 'file', 'attachment']);

/**
 * 提取结构化块。title/summary 不再拼进正文最前面 ——
 * 标题路径已经逐块携带上下文，summary 只作为整篇的前缀信息另作处理。
 */
export function editorJsBlocks(body: unknown): StructuredBlock[] {
  const doc = asEditorDoc(body);
  const out: StructuredBlock[] = [];
  /** 第 i 层放 level = i+1 的标题 */
  const headings: string[] = [];

  const currentPath = (): string[] => headings.filter(Boolean);

  for (const block of doc.blocks ?? []) {
    const data = block.data ?? {};
    const blockId = typeof block.id === 'string' && block.id.trim() ? block.id.trim() : null;

    if (block.type === 'header') {
      const text = stripHtml(String(data.text ?? '')).trim();
      const level = clampLevel(data.level);
      if (text) {
        headings[level - 1] = text;
        for (let i = level; i < headings.length; i += 1) {
          headings[i] = '';
        }
        out.push({
          blockId,
          text,
          raw: text,
          path: currentPath(),
          atomic: false,
          kind: 'text',
          sourceKey: null,
        });
      }
      continue;
    }

    const path = currentPath();

    if (block.type === 'paragraph' || block.type === 'quote') {
      const text = stripHtml(String(data.text ?? '')).trim();
      if (text) {
        out.push(makeBlock(blockId, text, text, path, 'text', false, null));
      }
      continue;
    }

    if (block.type === 'list') {
      const text = listText(data.items);
      if (text) {
        out.push(makeBlock(blockId, text, text, path, 'text', false, null));
      }
      continue;
    }

    if (block.type === 'checklist') {
      const text = checklistText(data.items);
      if (text) {
        out.push(makeBlock(blockId, text, text, path, 'text', false, null));
      }
      continue;
    }

    if (block.type === 'code') {
      const code = String(data.code ?? '').trim();
      if (code) {
        const language = String(data.language ?? '').trim();
        // 语言标记进向量文本：问「python 怎么写」时才带得上上下文
        const text = language ? `【代码：${language}】\n${code}` : code;
        out.push(makeBlock(blockId, text, text, path, 'code', true, null));
      }
      continue;
    }

    if (block.type === 'table') {
      const text = tableText(data);
      if (text) {
        out.push(makeBlock(blockId, text, text, path, 'table', true, null));
      }
      continue;
    }

    if (ATTACH_BLOCK_TYPES.has(block.type)) {
      const file = asRecord(data.file) ?? data;
      const name = String(
        data.title ?? data.name ?? file.title ?? file.name ?? '附件',
      ).trim();
      const url = attachmentUrl(data, file);
      const kind: StructuredBlockKind = isImage(name, url) ? 'image' : 'file';
      // URL 不进向量文本，只进 sourceKey
      const text = kind === 'image' ? `【图片】${name}` : `【附件：${name}】`;
      out.push(
        makeBlock(blockId, text, url ? `${text} ${url}` : text, path, kind, false, url),
      );
      continue;
    }

    if (block.type === 'image') {
      const file = asRecord(data.file);
      const caption = stripHtml(String(data.caption ?? '')).trim();
      const url = String(file?.url ?? data.url ?? '').trim();
      const text = caption || '【图片】';
      out.push(
        makeBlock(blockId, text, url ? `${text} 【图片】 ${url}` : text, path, 'image', false, url),
      );
      continue;
    }

    if (block.type === 'linkTool') {
      const meta = asRecord(data.meta);
      const title = String(meta?.title ?? data.link ?? '').trim();
      const desc = String(meta?.description ?? '').trim();
      const link = String(data.link ?? '').trim();
      // 链接地址不进向量文本
      const text = [title, desc].filter(Boolean).join('\n');
      if (text) {
        out.push(
          makeBlock(blockId, text, link ? `${text}\n${link}` : text, path, 'link', false, link),
        );
      }
      continue;
    }

    if (block.type === 'pageLink') {
      const title = String(data.title ?? data.slug ?? '').trim();
      if (title) {
        const text = `【页面链接：${title}】`;
        out.push(makeBlock(blockId, text, text, path, 'pageLink', false, null));
      }
      continue;
    }

    const fallback = typeof data.text === 'string' ? stripHtml(data.text).trim() : '';
    if (fallback) {
      out.push(makeBlock(blockId, fallback, fallback, path, 'text', false, null));
    }
  }

  return out;
}

function makeBlock(
  blockId: string | null,
  text: string,
  raw: string,
  path: string[],
  kind: StructuredBlockKind,
  atomic: boolean,
  sourceKey: string | null,
): StructuredBlock {
  return { blockId, text, raw, path, atomic, kind, sourceKey };
}

/** Editor.js header 的 level 是 1..6，缺省按 2 处理 */
function clampLevel(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return 2;
  }
  return Math.min(6, Math.max(1, Math.floor(n)));
}

/** 嵌套列表保留缩进层级，不再拍平成并列的短横线 */
function listText(items: unknown, depth = 0): string {
  if (!Array.isArray(items)) {
    return '';
  }
  const lines: string[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      const text = stripHtml(item).trim();
      if (text) lines.push(`${'  '.repeat(depth)}- ${text}`);
      continue;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as { content?: unknown; items?: unknown };
    const text = stripHtml(String(rec.content ?? '')).trim();
    if (text) lines.push(`${'  '.repeat(depth)}- ${text}`);
    const nested = listText(rec.items, depth + 1);
    if (nested) lines.push(nested);
  }
  return lines.join('\n');
}

function checklistText(items: unknown): string {
  if (!Array.isArray(items)) {
    return '';
  }
  const lines: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as { text?: unknown; checked?: unknown };
    const text = stripHtml(String(rec.text ?? '')).trim();
    if (!text) continue;
    lines.push(`${rec.checked ? '[x]' : '[ ]'} ${text}`);
  }
  return lines.join('\n');
}

/** 表格保留表头：每行都带上列名，召回后才知道数字是什么 */
function tableText(data: Record<string, unknown>): string {
  const content = Array.isArray(data.content) ? data.content : [];
  const rows = content
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => row.map((cell) => tableCell(cell)));
  if (!rows.length) {
    return '';
  }
  const labeled = formatLabeledTable('表格', rows, {
    headings: data.withHeadings !== false,
  });
  return labeled.replace('【表：表格】', '【表格】').replace('【表：表格 · ', '【表格 · ');
}

function tableCell(cell: unknown): string {
  if (cell && typeof cell === 'object' && 'content' in cell) {
    return stripHtml(String((cell as { content?: unknown }).content ?? '')).trim();
  }
  return stripHtml(String(cell ?? '')).trim();
}

function attachmentUrl(data: Record<string, unknown>, file: Record<string, unknown>): string {
  const raw = String(data.url ?? file.url ?? file.key ?? data.key ?? '').trim();
  if (!raw) {
    return '';
  }
  return resolvePublicFileUrl(raw) ?? raw;
}

function isImage(name: string, url: string): boolean {
  const ext = extOf(name) || extOf(url);
  return ext ? IMAGE_EXT.has(ext) : false;
}

function extOf(value: string): string {
  const clean = value.split('?')[0]?.split('#')[0] ?? '';
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

function asEditorDoc(body: unknown): { blocks?: RawBlock[] } {
  if (!body || typeof body !== 'object') {
    return { blocks: [] };
  }
  const doc = body as { blocks?: unknown };
  if (!Array.isArray(doc.blocks)) {
    return { blocks: [] };
  }
  return { blocks: doc.blocks as RawBlock[] };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function stripHtml(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}
