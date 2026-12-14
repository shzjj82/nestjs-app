import { ObjectLiteral, Repository } from 'typeorm';

/** 同一应用里下一个分类排序值，从 0 起。 */
export async function nextCategorySort(
  categories: Repository<ObjectLiteral>,
  appCode: string,
): Promise<number> {
  const raw = await categories
    .createQueryBuilder('c')
    .select('COALESCE(MAX(c.sort), -1)', 'n')
    .where('c.appCode = :appCode', { appCode })
    .getRawOne<{ n: string }>();
  return Number(raw?.n ?? -1) + 1;
}
