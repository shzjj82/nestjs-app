import { createHash } from 'crypto';
import { Repository } from 'typeorm';
import { aiTimeoutMs, ocrModel } from '../../ai/env';
import { addModelUsage, type ModelUsage } from '@app/common';
import { OcrCacheEntity } from './entity/cache.entity';
import { OcrItem } from './entity/job.entity';
import { requestOcrFile, requestOcrText } from './ocr-client';
import { ocrCacheKey, unwrapOcrMarkdown, type OcrFormat } from './ocr-format';

export const OCR_TEXT_MAX = 80_000;

/** 识别单张图并读写缓存。任务编排留在 OcrService。 */
export class OcrEngine {
  constructor(private readonly cache: Repository<OcrCacheEntity>) {}

  async recognizeAll(
    urls: string[],
    format: OcrFormat = 'plain',
  ): Promise<{ items: OcrItem[]; usage: ModelUsage | null }> {
    const items: OcrItem[] = [];
    let usage: ModelUsage | null = null;
    for (const url of urls) {
      const recognized = await this.recognizeItem(url, format);
      items.push(recognized.item);
      usage = addModelUsage(usage, recognized.usage);
    }
    return { items, usage };
  }

  async recognizeItem(
    url: string,
    format: OcrFormat = 'plain',
  ): Promise<{ item: OcrItem; usage: ModelUsage | null }> {
    try {
      const recognized = await this.recognizeUrl(url, format);
      return {
        item: { url, text: recognized.text.trim().slice(0, OCR_TEXT_MAX) },
        usage: recognized.usage,
      };
    } catch (err) {
      return {
        item: {
          url,
          text: '',
          error: err instanceof Error ? err.message : '识别失败',
        },
        usage: null,
      };
    }
  }

  async recognizeBytes(bytes: Buffer, mime: string): Promise<string> {
    const urlHash = createHash('sha256').update(bytes).digest('hex');
    const model = ocrModel();
    const cached = await this.cache.findOne({ where: { urlHash } });
    if (cached && cached.model === model) {
      return cached.text;
    }
    const recognized = await this.callOcrBytes(bytes, mime);
    await this.cache.save(
      this.cache.create({
        urlHash,
        url: `embedded:${urlHash}`,
        text: recognized.text,
        model,
      }),
    );
    return recognized.text;
  }

  async recognizeUrl(
    url: string,
    format: OcrFormat = 'plain',
  ): Promise<{ text: string; usage: ModelUsage | null }> {
    const urlHash = ocrCacheKey(url, format);
    const model = ocrModel();
    const cached = await this.cache.findOne({ where: { urlHash } });
    if (cached && cached.model === model) {
      return { text: cached.text, usage: null };
    }
    const recognized = await this.callOcr(url, format);
    await this.cache.save(
      this.cache.create({
        urlHash,
        url,
        text: recognized.text,
        model,
      }),
    );
    return recognized;
  }

  async callOcr(
    url: string,
    format: OcrFormat = 'plain',
  ): Promise<{ text: string; usage: ModelUsage | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    try {
      const recognized = await requestOcrText(url, controller.signal);
      return { text: formatText(recognized.text, format), usage: recognized.usage };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('OCR_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private async callOcrBytes(
    bytes: Buffer,
    mime: string,
  ): Promise<{ text: string; usage: ModelUsage | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    try {
      const recognized = await requestOcrFile(
        { bytes, mime, filename: mime.includes('png') ? 'image.png' : 'image.jpg' },
        controller.signal,
      );
      return { text: recognized.text, usage: recognized.usage };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('OCR_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

function formatText(text: string, format: OcrFormat): string {
  return format === 'markdown' ? unwrapOcrMarkdown(text) : text;
}
