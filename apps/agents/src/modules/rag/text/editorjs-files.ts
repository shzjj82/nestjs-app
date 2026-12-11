import type {
  EditorJsBlock,
  EditorJsDocument,
  ExtractedAttachment,
} from './editorjs-text';

export const ATTACH_BLOCK_TYPES = new Set(['attaches', 'file', 'attachment']);
export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);

/** 从 attaches / file / attachment 等 block 收集可解析附件 URL */
export function editorJsAttachments(body: unknown): ExtractedAttachment[] {
  const doc = asEditorDoc(body);
  const out: ExtractedAttachment[] = [];
  const seen = new Set<string>();
  for (const block of doc.blocks ?? []) {
    for (const item of attachmentFromBlock(block)) {
      const key = item.url;
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * 收集附件的全部可匹配标识（url / fileId / 拼出的公开地址），
 * 用于文档更新时对比「被删掉的附件」并清理向量。
 */
export function editorJsAttachmentKeys(body: unknown): string[] {
  const doc = asEditorDoc(body);
  const keys = new Set<string>();
  for (const block of doc.blocks ?? []) {
    if (!ATTACH_BLOCK_TYPES.has(block.type)) {
      continue;
    }
    const data = block.data ?? {};
    const file = asRecord(data.file) ?? data;
    for (const raw of [
      file?.url,
      data.url,
      file?.fileId,
      data.fileId,
      file?.key,
      data.key,
    ]) {
      if (typeof raw !== 'string' || !raw.trim()) {
        continue;
      }
      const value = raw.trim();
      keys.add(value);
      const resolved = resolvePublicFileUrl(value);
      if (resolved) {
        keys.add(resolved);
      }
    }
  }
  return [...keys];
}

/** 附件块有名字但解析不出 URL（常见：source=local 仅 fileId UUID） */
export function editorJsUnresolvedAttachments(body: unknown): string[] {
  const doc = asEditorDoc(body);
  const names: string[] = [];
  for (const block of doc.blocks ?? []) {
    if (!ATTACH_BLOCK_TYPES.has(block.type)) {
      continue;
    }
    const data = block.data ?? {};
    const file = asRecord(data.file) ?? data;
    const url = resolveAttachmentUrl(data, file);
    if (url) {
      continue;
    }
    const name = String(
      data.title ??
        data.name ??
        file?.title ??
        file?.name ??
        file?.fileId ??
        'unknown',
    ).trim();
    if (name) {
      names.push(name);
    }
  }
  return names;
}

/**
 * url / OSS key → 可下载的公开地址。
 * fileId 为对象键（含 /）时可拼 OSS_PUBLIC_BASE；纯 UUID 无法解析则返回空。
 */
export function resolvePublicFileUrl(raw: string): string {
  const value = raw.trim();
  if (!value) {
    return '';
  }
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  // 纯 UUID / 无路径：前端 local 占位，本服务无法定位对象
  if (!value.includes('/')) {
    return '';
  }
  const key = value.replace(/^\/+/, '');
  const base = publicObjectBase();
  return base ? `${base}/${key}` : '';
}

function publicObjectBase(): string {
  const configured = (
    process.env.OSS_PUBLIC_BASE ||
    process.env.UPLOAD_PUBLIC_BASE ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (configured) {
    return configured;
  }
  const bucket = (
    process.env.OSS_BUCKET ||
    process.env.UPLOAD_BUCKET ||
    ''
  ).trim();
  let region = (
    process.env.OSS_REGION ||
    process.env.UPLOAD_REGION ||
    ''
  ).trim();
  if (!bucket || !region) {
    return '';
  }
  if (!region.startsWith('oss-')) {
    region = `oss-${region}`;
  }
  return `https://${bucket}.${region}.aliyuncs.com`;
}

export function asEditorDoc(body: unknown): EditorJsDocument {
  if (
    body &&
    typeof body === 'object' &&
    Array.isArray((body as EditorJsDocument).blocks)
  ) {
    return body as EditorJsDocument;
  }
  return { blocks: [] };
}

export function attachmentFromBlock(
  block: EditorJsBlock,
): ExtractedAttachment[] {
  if (!ATTACH_BLOCK_TYPES.has(block.type)) {
    return [];
  }
  const data = block.data ?? {};
  const file = asRecord(data.file) ?? data;
  const url = resolveAttachmentUrl(data, file);
  if (!url) {
    return [];
  }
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
  if (!['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt'].includes(ext)) {
    return [];
  }
  return [{ name: name || `file.${ext}`, url, ext }];
}

export function resolveAttachmentUrl(
  data: Record<string, unknown>,
  file: Record<string, unknown> | null,
): string {
  const candidates = [
    file?.url,
    data.url,
    file?.fileId,
    data.fileId,
    file?.key,
    data.key,
  ];
  for (const raw of candidates) {
    if (typeof raw !== 'string' || !raw.trim()) {
      continue;
    }
    const resolved = resolvePublicFileUrl(raw);
    if (resolved) {
      return resolved;
    }
  }
  return '';
}

export function extFromMime(mime: string): string {
  const map: Record<string, string> = {
    'application/pdf': 'pdf',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'text/plain': 'txt',
    'text/csv': 'csv',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
  };
  return map[mime.trim().toLowerCase()] ?? '';
}

export function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+\n/g, '\n')
    .trim();
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function fileNameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.split('/').pop() ?? '');
  } catch {
    return url.split('/').pop() ?? '';
  }
}

export function extFromName(name: string): string {
  const base = name.split('?')[0] ?? name;
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i + 1).toLowerCase() : '';
}
