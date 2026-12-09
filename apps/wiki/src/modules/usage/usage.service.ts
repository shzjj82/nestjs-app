import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { asRecord, MQTT_PATTERNS, optionalString, readModelUsage, rpcFail, UPLOAD_CLIENT } from '@app/common';
import { callDownstream } from '../../common/downstream';
import { WikiStorageObjectEntity } from './entity/wiki-storage-object.entity';
import { WikiTokenUsageEntity } from './entity/wiki-token-usage.entity';
import { repairMultipartFilename } from './filename';
import { usageFileQuery, usagePageWindow } from './usage-page';
import { parseUsagePeriod, usageWindow, type UsagePeriod } from './usage-period';

const FILE_LIMIT = 500;
const SOURCES = new Set(['chat', 'ocr', 'vision']);

@Injectable()
export class UsageService implements OnModuleInit {
  private readonly logger = new Logger('WikiUsage');

  constructor(
    @InjectRepository(WikiStorageObjectEntity)
    private readonly files: Repository<WikiStorageObjectEntity>,
    @InjectRepository(WikiTokenUsageEntity)
    private readonly tokens: Repository<WikiTokenUsageEntity>,
    @Inject(UPLOAD_CLIENT) private readonly upload: ClientProxy,
  ) {}

  async onModuleInit() {
    await this.upload.connect();
  }

  async query(payload: Record<string, unknown>) {
    const accountId = requireAccount(payload);
    const period = parseUsagePeriod(payload.period) ?? parseUsagePeriod(asRecord(payload.query).period);
    if (!period) {
      rpcFail(400, 'period 只能是 month、quarter 或 year');
    }
    const window = usageWindow(period, new Date());
    const fileQuery = usageFileQuery(payload);
    const [tokenRow, storageRow] = await Promise.all([
      this.tokens
        .createQueryBuilder('t')
        .select('COALESCE(SUM(t.prompt_tokens), 0)', 'prompt')
        .addSelect('COALESCE(SUM(t.completion_tokens), 0)', 'completion')
        .addSelect('COALESCE(SUM(t.total_tokens), 0)', 'total')
        .where('t.account_id = :accountId', { accountId })
        .andWhere('t.created_at >= :from AND t.created_at < :to', window)
        .getRawOne<{ prompt: string; completion: string; total: string }>(),
      this.files
        .createQueryBuilder('f')
        .select('COALESCE(SUM(f.size), 0)', 'bytes')
        .addSelect('COUNT(*)', 'count')
        .where('f.account_id = :accountId', { accountId })
        .getRawOne<{ bytes: string; count: string }>(),
    ]);
    const count = asInt(storageRow?.count);
    const pageWindow = fileQuery.mode === 'page' ? usagePageWindow(count, fileQuery.page, fileQuery.pageSize) : null;
    const files =
      fileQuery.mode === 'none'
        ? []
        : await this.files.find({
            where: { accountId },
            order: { createdAt: 'DESC' },
            skip: pageWindow?.skip ?? 0,
            take: pageWindow?.pageSize ?? FILE_LIMIT,
          });
    const urls = await this.fileUrls(files.map((file) => file.objectKey));
    return {
      period,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      tokens: {
        prompt: asInt(tokenRow?.prompt),
        completion: asInt(tokenRow?.completion),
        total: asInt(tokenRow?.total),
      },
      storage: {
        bytes: asInt(storageRow?.bytes),
        count,
        ...(pageWindow ? { page: pageWindow.page, pageSize: pageWindow.pageSize, pages: pageWindow.pages } : {}),
        ...(fileQuery.mode === 'none'
          ? {}
          : {
              files: files.map((file) => ({
                key: file.objectKey,
                name: repairMultipartFilename(file.name),
                size: asInt(file.size),
                contentType: file.contentType,
                url: urls.get(file.objectKey) ?? '',
                createdAt: file.createdAt.toISOString(),
              })),
            }),
      },
    };
  }

  /** 上传成功后记一笔。没有登录账号或写库失败都不影响上传本身。 */
  async rememberUpload(payload: Record<string, unknown>, stored: unknown): Promise<void> {
    const accountId = optionalString(asRecord(payload._session).accountId);
    const row = asRecord(stored);
    const objectKey = optionalString(row.key);
    const size = asInt(row.size);
    if (!accountId || !objectKey || size < 0 || !Number.isFinite(Number(row.size))) {
      return;
    }
    const name = repairMultipartFilename(optionalString(payload.filename) || objectKey).slice(0, 200);
    const contentType = (optionalString(row.contentType) || 'application/octet-stream').slice(0, 200);
    try {
      await this.files.upsert(
        { accountId, objectKey, name, size: String(size), contentType },
        ['objectKey'],
      );
    } catch (err) {
      this.logger.warn(`记录上传失败: ${messageOf(err)}`);
    }
  }

  async forgetUpload(payload: Record<string, unknown>): Promise<void> {
    const objectKey = optionalString(payload.key);
    if (!objectKey) return;
    try {
      await this.files.delete({ objectKey });
    } catch (err) {
      this.logger.warn(`移除上传记录失败: ${messageOf(err)}`);
    }
  }

  /** 用量查询失败不能挡住文件列表。地址解析失败时文件仍返回，只是暂时打不开。 */
  private async fileUrls(keys: string[]): Promise<Map<string, string>> {
    if (!keys.length) return new Map();
    try {
      const result = await callDownstream<{ items?: { key?: string; url?: string }[] }>(
        this.upload,
        MQTT_PATTERNS.UPLOAD_LOCATE,
        { keys },
        8_000,
        '上传服务不可用',
      );
      const urls = new Map<string, string>();
      for (const item of result.items ?? []) {
        if (item.key && item.url) urls.set(item.key, item.url);
      }
      return urls;
    } catch (err) {
      this.logger.warn(`解析文件地址失败: ${messageOf(err)}`);
      return new Map();
    }
  }

  /** 记下一次模型消耗。dedupeKey 相同的只记第一次。 */
  async rememberTokens(
    payload: Record<string, unknown>,
    source: string,
    usage: unknown,
    dedupeKey?: string | null,
  ): Promise<void> {
    const accountId = optionalString(asRecord(payload._session).accountId);
    const parsed = readModelUsage(usage && typeof usage === 'object' && !('usage' in (usage as object)) ? { usage } : usage);
    if (!accountId || !parsed || !SOURCES.has(source)) return;
    try {
      await this.tokens.insert({
        accountId,
        source,
        promptTokens: parsed.promptTokens,
        completionTokens: parsed.completionTokens,
        totalTokens: parsed.totalTokens,
        dedupeKey: dedupeKey?.slice(0, 80) || null,
      });
    } catch (err) {
      if (isUniqueViolation(err)) return;
      this.logger.warn(`记录 token 失败: ${messageOf(err)}`);
    }
  }
}

export function omitUsage<T>(result: T): T {
  if (!result || typeof result !== 'object') return result;
  const copy = { ...(result as object) } as T & { usage?: unknown };
  delete copy.usage;
  return copy;
}

function requireAccount(payload: Record<string, unknown>): string {
  const accountId = optionalString(asRecord(payload._session).accountId);
  if (!accountId) {
    rpcFail(401, '需要登录', 'UNAUTHORIZED');
  }
  return accountId;
}

function asInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof QueryFailedError && (err as { code?: string }).code === '23505';
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type { UsagePeriod };
