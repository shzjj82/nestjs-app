import { Repository } from 'typeorm';
import { WikiStorageObjectEntity } from './entity/wiki-storage-object.entity';
import { WikiTokenUsageEntity } from './entity/wiki-token-usage.entity';

export async function sumTokenUsage(
  tokens: Repository<WikiTokenUsageEntity>,
  accountId: string,
  window: { from: Date; to: Date },
): Promise<{ prompt: string; completion: string; total: string } | undefined> {
  return tokens
    .createQueryBuilder('t')
    .select('COALESCE(SUM(t.prompt_tokens), 0)', 'prompt')
    .addSelect('COALESCE(SUM(t.completion_tokens), 0)', 'completion')
    .addSelect('COALESCE(SUM(t.total_tokens), 0)', 'total')
    .where('t.account_id = :accountId', { accountId })
    .andWhere('t.created_at >= :from AND t.created_at < :to', window)
    .getRawOne<{ prompt: string; completion: string; total: string }>();
}

export async function sumStorage(
  files: Repository<WikiStorageObjectEntity>,
  accountId: string,
): Promise<{ bytes: string; count: string } | undefined> {
  return files
    .createQueryBuilder('f')
    .select('COALESCE(SUM(f.size), 0)', 'bytes')
    .addSelect('COUNT(*)', 'count')
    .where('f.account_id = :accountId', { accountId })
    .getRawOne<{ bytes: string; count: string }>();
}
