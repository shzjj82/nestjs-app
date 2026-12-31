import { formatLabeledTable } from './table-text';
import {
  ATTACH_BLOCK_TYPES,
  asEditorDoc,
  asRecord,
  extFromMime,
  extFromName,
  fileNameFromUrl,
  IMAGE_EXT,
  resolveAttachmentUrl,
  stripHtml,
} from './editorjs-files';

export type EditorJsBlock = {
  id?: string;
  type: string;
  data: Record<string, unknown>;
};

export type EditorJsDocument = {
  time?: number;
  version?: string;
  blocks?: EditorJsBlock[];
};

export type ExtractedAttachment = {
  name: string;
  url: string;
  ext: string;
};

export {
  editorJsAttachmentKeys,
  editorJsAttachments,
  editorJsUnresolvedAttachments,
  resolvePublicFileUrl,
} from './editorjs-files';

/** 从 EditorJS 抽出纯文本（去 HTML） */
export function editorJsToText(
  body: unknown,
  title = '',
  summary = '',
): string {
  const parts: string[] = [];
  if (title.trim()) {
    parts.push(title.trim());
  }
  if (summary.trim()) {
    parts.push(summary.trim());
  }
  const doc = asEditorDoc(body);
  for (const block of doc.blocks ?? []) {
    const text = blockToText(block);
    if (text) {
      parts.push(text);
    }
  }
  return parts
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 页面图片和图片附件的公开地址，供 OCR。同一地址只保留一次。 */
export function editorJsImages(body: unknown): string[] {
  const doc = asEditorDoc(body);
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (url: string) => {
    if (!url || seen.has(url)) {
      return;
    }
    seen.add(url);
    out.push(url);
  };
  for (const block of doc.blocks ?? []) {
    const data = block.data ?? {};
    const file = asRecord(data.file);
    if (block.type === 'image') {
      push(resolveAttachmentUrl(data, file));
      continue;
    }
    if (!ATTACH_BLOCK_TYPES.has(block.type)) {
      continue;
    }
    const url = resolveAttachmentUrl(data, file ?? data);
    const name = String(
      data.title ??
        data.name ??
        file?.title ??
        file?.name ??
        fileNameFromUrl(url),
    ).trim();
    const ext =
      extFromName(name) ||
      extFromName(url) ||
      extFromMime(String(data.mime ?? file?.mime ?? ''));
    if (IMAGE_EXT.has(ext)) {
      push(url);
    }
  }
  return out;
}

function blockToText(block: EditorJsBlock): string {
  const data = block.data ?? {};
  switch (block.type) {
    case 'header':
    case 'paragraph':
    case 'quote':
      return stripHtml(String(data.text ?? ''));
    case 'list': {
      const items = Array.isArray(data.items) ? data.items : [];
      return items
        .map((item) => {
          if (typeof item === 'string') {
            return `- ${stripHtml(item)}`;
          }
          if (item && typeof item === 'object' && 'content' in item) {
            return `- ${stripHtml(String((item as { content?: unknown }).content ?? ''))}`;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
    }
    case 'checklist': {
      const items = Array.isArray(data.items) ? data.items : [];
      return items
        .map((item) => {
          if (!item || typeof item !== 'object') {
            return '';
          }
          const rec = item as { text?: unknown; checked?: unknown };
          const mark = rec.checked ? '[x]' : '[ ]';
          return `${mark} ${stripHtml(String(rec.text ?? ''))}`;
        })
        .filter((line) => line.length > 4)
        .join('\n');
    }
    case 'code':
      return String(data.code ?? '').trim();
    case 'table':
      return tableBlockText(data);
    case 'attaches':
    case 'file':
    case 'attachment': {
      const file = asRecord(data.file) ?? data;
      const title = String(
        data.title ?? data.name ?? file?.title ?? file?.name ?? '附件',
      ).trim();
      const url = resolveAttachmentUrl(data, file);
      return url
        ? `【附件：${title}】 ${url}`
        : title
          ? `【附件：${title}】`
          : '';
    }
    case 'linkTool': {
      const meta = asRecord(data.meta);
      const title = String(meta?.title ?? data.link ?? '').trim();
      const desc = String(meta?.description ?? '').trim();
      const link = String(data.link ?? '').trim();
      return [title, desc, link].filter(Boolean).join('\n');
    }
    case 'image': {
      const file = asRecord(data.file);
      const caption = stripHtml(String(data.caption ?? ''));
      const url = String(file?.url ?? data.url ?? '').trim();
      return [caption, url ? `【图片】 ${url}` : ''].filter(Boolean).join('\n');
    }
    case 'pageLink': {
      const title = String(data.title ?? data.slug ?? '').trim();
      return title ? `【页面链接：${title}】` : '';
    }
    default: {
      if (typeof data.text === 'string') {
        return stripHtml(data.text);
      }
      return '';
    }
  }
}

function tableCell(cell: unknown): string {
  if (cell && typeof cell === 'object' && 'content' in cell) {
    return stripHtml(
      String((cell as { content?: unknown }).content ?? ''),
    ).trim();
  }
  return stripHtml(String(cell ?? '')).trim();
}

/** 每一行都带上表头。没有表头时用列序号，避免把第一行数据当成列名。 */
function tableBlockText(data: Record<string, unknown>): string {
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
  return labeled
    .replace('【表：表格】', '【表格】')
    .replace('【表：表格 · ', '【表格 · ');
}

/** 面向深度问答阅读和改写的轻量 Markdown 导出：保留标题、列表、代码块、表格和待办状态。 */
export function editorJsToMarkdown(
  body: unknown,
  title = '',
  summary = '',
): string {
  const parts: string[] = [];
  if (summary.trim()) {
    parts.push(`> ${summary.trim()}`);
  }
  const doc = asEditorDoc(body);
  for (const block of doc.blocks ?? []) {
    const md = blockToMarkdown(block);
    if (md) {
      parts.push(md);
    }
  }
  const rendered = parts
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (rendered) {
    return rendered;
  }
  return title.trim();
}

function blockToMarkdown(block: EditorJsBlock): string {
  const data = block.data ?? {};
  switch (block.type) {
    case 'header': {
      const level = Math.min(6, Math.max(1, Math.floor(Number(data.level) || 2)));
      const text = stripHtml(String(data.text ?? '')).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    case 'paragraph':
      return stripHtml(String(data.text ?? '')).trim();
    case 'quote': {
      const text = stripHtml(String(data.text ?? '')).trim();
      const caption = stripHtml(String(data.caption ?? '')).trim();
      if (!text) {
        return '';
      }
      const quoted = text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      return caption ? `${quoted}\n> — ${caption}` : quoted;
    }
    case 'list': {
      const ordered = data.style === 'ordered';
      const items = Array.isArray(data.items) ? data.items : [];
      return formatMarkdownList(items, ordered, 0);
    }
    case 'checklist': {
      const items = Array.isArray(data.items) ? data.items : [];
      return items
        .map((item) => {
          if (!item || typeof item !== 'object') {
            return '';
          }
          const rec = item as { text?: unknown; checked?: unknown };
          const text = stripHtml(String(rec.text ?? '')).trim();
          return text ? `- [${rec.checked ? 'x' : ' '}] ${text}` : '';
        })
        .filter(Boolean)
        .join('\n');
    }
    case 'todo': {
      const items = Array.isArray(data.items) ? data.items : [];
      return items
        .map((item) => {
          if (!item || typeof item !== 'object') {
            return '';
          }
          const rec = item as {
            text?: unknown;
            status?: unknown;
            done?: unknown;
            start?: unknown;
            end?: unknown;
          };
          const text = stripHtml(String(rec.text ?? '')).trim();
          const start = String(rec.start ?? '').trim();
          const end = String(rec.end ?? '').trim();
          if (!text && !start && !end) {
            return '';
          }
          const status =
            rec.status === 'pending' ||
            rec.status === 'in_progress' ||
            rec.status === 'done' ||
            rec.status === 'cancelled'
              ? rec.status
              : rec.done
                ? 'done'
                : 'pending';
          const mark = status === 'done' ? 'x' : status === 'cancelled' ? '-' : ' ';
          const range = start || end ? ` (${start || '?'}–${end || '?'})` : '';
          return `- [${mark}] ${text}${range}`;
        })
        .filter(Boolean)
        .join('\n');
    }
    case 'code': {
      const code = String(data.code ?? '').trimEnd();
      if (!code) {
        return '';
      }
      const lang = String(data.language ?? data.lang ?? '').trim().replace(/[^a-zA-Z0-9_+-]/g, '');
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    case 'table':
      return tableBlockMarkdown(data);
    case 'delimiter':
      return '---';
    case 'toggle': {
      const summary = stripHtml(String(data.summary ?? data.title ?? '')).trim();
      const body = stripHtml(String(data.text ?? data.body ?? '')).trim();
      return [summary ? `### ${summary}` : '', body].filter(Boolean).join('\n\n');
    }
    case 'image': {
      const file = asRecord(data.file);
      const caption = stripHtml(String(data.caption ?? '')).trim();
      const url = String(file?.url ?? data.url ?? '').trim();
      if (!url) {
        return caption;
      }
      return `![${caption}](${url})`;
    }
    default:
      return blockToText(block);
  }
}

function formatMarkdownList(items: unknown[], ordered: boolean, depth: number): string {
  const indent = '  '.repeat(depth);
  const lines: string[] = [];
  items.forEach((item, index) => {
    const prefix = ordered ? `${index + 1}. ` : '- ';
    if (typeof item === 'string') {
      const text = stripHtml(item).trim();
      if (text) {
        lines.push(`${indent}${prefix}${text}`);
      }
      return;
    }
    if (item && typeof item === 'object') {
      const rec = item as { content?: unknown; items?: unknown[] };
      const text = stripHtml(String(rec.content ?? '')).trim();
      if (text) {
        lines.push(`${indent}${prefix}${text}`);
      }
      if (Array.isArray(rec.items) && rec.items.length) {
        const child = formatMarkdownList(rec.items, ordered, depth + 1);
        if (child) {
          lines.push(child);
        }
      }
    }
  });
  return lines.join('\n');
}

function tableBlockMarkdown(data: Record<string, unknown>): string {
  const content = Array.isArray(data.content) ? data.content : [];
  const rows = content
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => row.map((cell) => tableCell(cell).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')));
  if (!rows.length) {
    return '';
  }
  const cols = Math.max(...rows.map((row) => row.length));
  if (cols <= 0) {
    return '';
  }
  const pad = (row: string[]) =>
    Array.from({ length: cols }, (_, i) => row[i] ?? '');
  const withHeadings = data.withHeadings !== false;
  const header = withHeadings ? pad(rows[0]) : Array.from({ length: cols }, (_, i) => `列${i + 1}`);
  const body = (withHeadings ? rows.slice(1) : rows).map(pad);
  const sep = Array.from({ length: cols }, () => '---');
  return [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}
