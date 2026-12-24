import { createHash } from 'crypto';
import { asRecord, optionalString, rpcFail } from '@app/common';

/** plain 只留文字。markdown 保留标题、列表、表格这些版式。 */
export type OcrFormat = 'plain' | 'markdown';

export function ocrFormatOf(payload: unknown): OcrFormat {
  const value = optionalString(asRecord(payload).format);
  if (!value || value === 'plain') {
    return 'plain';
  }
  if (value === 'markdown') {
    return 'markdown';
  }
  rpcFail(400, 'format 只能是 plain 或 markdown');
}

/** 纯文字沿用原来的地址哈希，保留格式单独成一条缓存，互不覆盖。 */
export function ocrCacheKey(source: string, format: OcrFormat): string {
  const material = format === 'plain' ? source : `${format}\0${source}`;
  return createHash('sha256').update(material).digest('hex');
}

/** 去掉 DeepSeek OCR 的定位标记，只留可读文字。 */
export function stripOcrMarkup(raw: string): string {
  return raw
    .replace(/<｜box｜>[\s\S]*?<｜\/box｜>/g, '')
    .replace(/<｜\/?ref｜>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 模型有时会把整篇 Markdown 再包进围栏。只拆掉最外层这一层。 */
export function unwrapOcrMarkdown(raw: string): string {
  const text = raw.trim();
  if (!text.startsWith('```')) {
    return text;
  }
  const firstBreak = text.indexOf('\n');
  const end = text.lastIndexOf('\n```');
  if (firstBreak < 0 || end <= firstBreak) {
    return text;
  }
  const opener = text.slice(0, firstBreak).trim();
  if (!/^```(?:markdown|md)?$/i.test(opener)) {
    return text;
  }
  const closer = text.slice(end).trim();
  if (closer !== '```') {
    return text;
  }
  return text.slice(firstBreak + 1, end).trim();
}
