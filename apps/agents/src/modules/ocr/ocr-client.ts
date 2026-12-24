import { readModelUsage, type ModelUsage } from '@app/common';
import { deepseekToolsUrl, ocrApiBase, ocrApiKey } from '../../ai/env';
import { stripOcrMarkup } from './ocr-format';

const OCR_FILE_MAX = 100 * 1024 * 1024;

export type OcrFile = {
  bytes: Buffer;
  filename: string;
  mime: string;
};

/** 下载公开图片，或解开 data URL，供 DeepSeek OCR 上传。 */
export async function loadOcrFile(source: string, signal?: AbortSignal): Promise<OcrFile> {
  const value = source.trim();
  if (value.startsWith('data:')) {
    return fileFromDataUrl(value);
  }
  const res = await fetch(value, { signal });
  if (!res.ok) {
    throw new Error(`OCR_FETCH_${res.status}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) {
    throw new Error('OCR_EMPTY_FILE');
  }
  if (bytes.length > OCR_FILE_MAX) {
    throw new Error('OCR_FILE_TOO_LARGE');
  }
  const mime = res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
  return { bytes, filename: filenameFromUrl(value, mime), mime };
}

export async function requestOcrFile(
  file: OcrFile,
  signal?: AbortSignal,
): Promise<{ text: string; usage: ModelUsage | null }> {
  const apiKey = ocrApiKey();
  if (!apiKey) {
    throw new Error('AI_OCR_NOT_CONFIGURED');
  }
  const body = new FormData();
  body.set('purpose', 'text_recognition');
  body.set('file', new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.filename);
  const res = await fetch(deepseekToolsUrl('ocr', ocrApiBase()), {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
    body,
  });
  const raw = await res.text();
  const payload = parseOcrBody(raw);
  if (!res.ok || payload.error) {
    const detail =
      payload.error && typeof payload.error === 'object' && 'message' in payload.error
        ? String((payload.error as { message: unknown }).message)
        : raw.slice(0, 300);
    throw new Error(`OCR_${res.status}: ${detail}`);
  }
  return {
    text: textFromOcrPages(payload.pages),
    usage: readModelUsage(payload),
  };
}

export async function requestOcrText(
  source: string,
  signal?: AbortSignal,
): Promise<{ text: string; usage: ModelUsage | null }> {
  const file = await loadOcrFile(source, signal);
  return requestOcrFile(file, signal);
}

export function textFromOcrPages(pages: unknown): string {
  if (!Array.isArray(pages)) {
    return '';
  }
  return pages
    .map((page) => {
      if (!page || typeof page !== 'object' || !('text' in page)) {
        return '';
      }
      return stripOcrMarkup(String((page as { text?: unknown }).text ?? ''));
    })
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

/** 兼容旧测试：从聊天式 OCR 响应里取文字。 */
export function textFromOcrMessage(content: unknown): string {
  if (typeof content === 'string') {
    return stripOcrMarkup(content);
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return stripOcrMarkup(
    content
      .map((part) => {
        if (typeof part === 'string') {
          return part;
        }
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join(''),
  );
}

function parseOcrBody(raw: string): {
  pages?: unknown;
  usage?: unknown;
  error?: unknown;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  try {
    return JSON.parse(trimmed) as { pages?: unknown; usage?: unknown; error?: unknown };
  } catch {
    throw new Error('OCR_BAD_RESPONSE');
  }
}

function fileFromDataUrl(value: string): OcrFile {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(value);
  if (!match) {
    throw new Error('OCR_BAD_DATA_URL');
  }
  const mime = match[1] || 'application/octet-stream';
  const bytes = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]));
  if (!bytes.length) {
    throw new Error('OCR_EMPTY_FILE');
  }
  return { bytes, filename: filenameFromMime(mime), mime };
}

function filenameFromUrl(url: string, mime: string): string {
  try {
    const name = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (name && /\.[a-z0-9]+$/i.test(name)) {
      return name.slice(0, 180);
    }
  } catch {
    // 地址解析失败时按 MIME 起名
  }
  return filenameFromMime(mime);
}

function filenameFromMime(mime: string): string {
  if (mime.includes('png')) return 'image.png';
  if (mime.includes('webp')) return 'image.webp';
  if (mime.includes('gif')) return 'image.gif';
  if (mime.includes('pdf')) return 'document.pdf';
  return 'image.jpg';
}
