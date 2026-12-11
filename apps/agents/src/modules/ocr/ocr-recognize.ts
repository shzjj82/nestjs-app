import { createHash } from 'crypto';
import { Repository } from 'typeorm';
import { aiTimeoutMs, ocrModel } from '../../ai/env';
import { addModelUsage, type ModelUsage } from '@app/common';
import { OcrCacheEntity } from './entity/cache.entity';
import { OcrItem } from './entity/job.entity';
import { PROMPT_CODES } from '../prompts/codes';
import { PromptsService } from '../prompts/prompts.service';
import { requestOcrText } from './ocr-client';
import { ocrCacheKey, unwrapOcrMarkdown, type OcrFormat } from './ocr-format';

export const OCR_TEXT_MAX = 80_000;

/** 识别单张图并读写缓存。任务编排留在 OcrService。 */
export class OcrEngine {
  constructor(
    private readonly cache: Repository<OcrCacheEntity>,
    private readonly prompts: PromptsService,
  ) {}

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
    const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
    const text = (await this.callOcr(dataUrl)).text;
    await this.cache.save(
      this.cache.create({
        urlHash,
        url: `embedded:${urlHash}`,
        text,
        model,
      }),
    );
    return text;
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
      const prompt = await this.prompts.text(
        format === 'markdown'
          ? PROMPT_CODES.ocrImageFormat
          : PROMPT_CODES.ocrImage,
      );
      const recognized = await requestOcrText(url, prompt, controller.signal);
      const text =
        format === 'markdown'
          ? unwrapOcrMarkdown(recognized.text)
          : recognized.text;
      return { text, usage: recognized.usage };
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
