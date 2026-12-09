import { createHash, randomBytes } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { aiTimeoutMs, ocrConfigured, ocrModel } from '../../ai/env';
import { addModelUsage, asRecord, optionalString, rpcFail, type ModelUsage } from '@app/common';
import { OcrCacheEntity } from './entity/cache.entity';
import { OcrItem, OcrJobEntity } from './entity/job.entity';
import { PROMPT_CODES } from '../prompts/codes';
import { PromptsService } from '../prompts/prompts.service';
import { requestOcrText } from './ocr-client';
import { ocrCacheKey, ocrFormatOf, unwrapOcrMarkdown, type OcrFormat } from './ocr-format';
import { mapPool } from '../../support/map-pool';

const MAX_IMAGES = 9;
const INDEX_IMAGES = 8;
const TEXT_MAX = 80_000;

@Injectable()
export class OcrService {
  private readonly logger = new Logger('AgentsOcr');

  constructor(
    @InjectRepository(OcrCacheEntity) private readonly cache: Repository<OcrCacheEntity>,
    @InjectRepository(OcrJobEntity) private readonly jobs: Repository<OcrJobEntity>,
    private readonly prompts: PromptsService,
  ) {}

  /** 文件内嵌图片。按内容哈希缓存，同一张图重复索引不再请求模型。 */
  async textsForEmbedded(
    images: Array<{ bytes: Buffer; mime: string }>,
  ): Promise<string[]> {
    if (!images.length) {
      return [];
    }
    if (!ocrConfigured()) {
      this.logger.warn('skip embedded image ocr: AI_OCR_NOT_CONFIGURED');
      return [];
    }
    const recognized = await mapPool(images.slice(0, INDEX_IMAGES), 4, async (image) => {
      try {
        return (await this.recognizeBytes(image.bytes, image.mime)).trim().slice(0, TEXT_MAX);
      } catch (err) {
        this.logger.warn(
          `skip embedded image ocr: ${err instanceof Error ? err.message : String(err)}`,
        );
        return '';
      }
    });
    return recognized.filter(Boolean);
  }

  /** 索引用：失败或未配置的图片跳过，不让整篇文档索引失败。 */
  async textsForIndex(urls: string[]): Promise<Array<{ url: string; text: string }>> {
    if (!ocrConfigured()) {
      if (urls.length) {
        this.logger.warn('skip image ocr: AI_OCR_NOT_CONFIGURED');
      }
      return [];
    }
    const recognized = await mapPool(urls.slice(0, INDEX_IMAGES), 4, async (url) => {
      try {
        const text = (await this.recognizeUrl(url)).text.trim().slice(0, TEXT_MAX);
        return text ? { url, text } : null;
      } catch (err) {
        this.logger.warn(
          `skip image ocr ${url.slice(0, 120)}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }
    });
    return recognized.filter((item) => item !== null);
  }

  async recognize(payload: unknown) {
    requireCaller(payload);
    this.assertConfigured();
    const urls = imageUrlsOf(payload);
    const recognized = await this.recognizeAll(urls, ocrFormatOf(payload));
    return { items: recognized.items, ...(recognized.usage ? { usage: recognized.usage } : {}) };
  }

  async createTask(payload: unknown) {
    const caller = requireCaller(payload);
    this.assertConfigured();
    const urls = imageUrlsOf(payload);
    const format = ocrFormatOf(payload);
    const job = await this.jobs.save(
      this.jobs.create({
        id: randomBytes(12).toString('base64url').slice(0, 16),
        bizCode: caller.bizCode,
        accountId: caller.accountId,
        status: 'pending',
        imageUrls: urls,
        format,
        result: null,
        errorMessage: null,
        finishedAt: null,
      }),
    );
    void this.runJob(job.id);
    return { jobId: job.id, status: 'pending' };
  }

  async findTask(payload: unknown) {
    const caller = requireCaller(payload);
    const id = optionalString(asRecord(payload).id);
    if (!id) {
      rpcFail(400, '缺少任务 id');
    }
    const job = await this.jobs.findOne({
      where: { id, bizCode: caller.bizCode, accountId: caller.accountId },
    });
    if (!job) {
      rpcFail(404, '识别任务不存在');
    }
    return toJobView(job);
  }

  async *streamItems(
    payload: unknown,
  ): AsyncGenerator<OcrItem | { done: true; items: OcrItem[]; usage?: ModelUsage }> {
    requireCaller(payload);
    this.assertConfigured();
    const urls = imageUrlsOf(payload);
    const format = ocrFormatOf(payload);
    const items: OcrItem[] = [];
    let usage: ModelUsage | null = null;
    for (const url of urls) {
      const recognized = await this.recognizeItem(url, format);
      items.push(recognized.item);
      usage = addModelUsage(usage, recognized.usage);
      yield recognized.item;
    }
    yield { done: true, items, ...(usage ? { usage } : {}) };
  }

  private async runJob(id: string) {
    const job = await this.jobs.findOne({ where: { id } });
    if (!job || job.status !== 'pending') {
      return;
    }
    await this.jobs.update(id, { status: 'running' });
    try {
      const recognized = await this.recognizeAll(job.imageUrls, jobFormat(job.format));
      await this.jobs.update(id, {
        status: 'done',
        result: {
          items: recognized.items,
          ...(recognized.usage ? { usage: recognized.usage } : {}),
        },
        finishedAt: new Date(),
      });
    } catch (err) {
      await this.jobs.update(id, {
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : '识别失败',
        finishedAt: new Date(),
      });
    }
  }

  private async recognizeAll(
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

  private async recognizeItem(
    url: string,
    format: OcrFormat = 'plain',
  ): Promise<{ item: OcrItem; usage: ModelUsage | null }> {
    try {
      const recognized = await this.recognizeUrl(url, format);
      return {
        item: { url, text: recognized.text.trim().slice(0, TEXT_MAX) },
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

  private async recognizeBytes(bytes: Buffer, mime: string): Promise<string> {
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

  private async recognizeUrl(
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

  private async callOcr(
    url: string,
    format: OcrFormat = 'plain',
  ): Promise<{ text: string; usage: ModelUsage | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    try {
      const prompt = await this.prompts.text(
        format === 'markdown' ? PROMPT_CODES.ocrImageFormat : PROMPT_CODES.ocrImage,
      );
      const recognized = await requestOcrText(url, prompt, controller.signal);
      const text = format === 'markdown' ? unwrapOcrMarkdown(recognized.text) : recognized.text;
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

  private assertConfigured() {
    if (!ocrConfigured()) {
      rpcFail(503, 'AI_OCR_NOT_CONFIGURED');
    }
  }
}

function requireCaller(payload: unknown): { bizCode: string; accountId: string } {
  const body = asRecord(payload);
  const bizCode = optionalString(body._bizCode);
  const accountId = optionalString(asRecord(body._session).accountId);
  if (!bizCode) {
    rpcFail(400, '缺少业务标识');
  }
  if (!accountId) {
    rpcFail(401, '请使用账户登录后再识别');
  }
  return { bizCode, accountId };
}

export function imageUrlsOf(payload: unknown): string[] {
  const raw = asRecord(payload).imageUrls;
  const urls = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string').map((item) => item.trim())
    : [];
  const unique = [...new Set(urls.filter(Boolean))];
  if (!unique.length) {
    rpcFail(400, '请提供 imageUrls');
  }
  if (unique.length > MAX_IMAGES) {
    rpcFail(400, `一次最多识别 ${MAX_IMAGES} 张图片`);
  }
  for (const url of unique) {
    if (!/^https?:\/\//i.test(url) || url.length > 2000) {
      rpcFail(400, 'imageUrls 须为 http(s) 地址');
    }
  }
  return unique;
}

function jobFormat(value: string | null | undefined): OcrFormat {
  return value === 'markdown' ? 'markdown' : 'plain';
}

function toJobView(job: OcrJobEntity) {
  return {
    jobId: job.id,
    status: job.status,
    items: job.result?.items ?? [],
    ...(job.result?.usage ? { usage: job.result.usage } : {}),
    error: job.errorMessage,
  };
}
