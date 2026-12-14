import { ObjectLiteral, Repository } from 'typeorm';
import { documentHasTagSql } from './document-list';

/**
 * 把文档 props.tags 里的某个标签换成新 slug，保留数组顺序。
 * $1 应用，$2 匹配旧标签，$3 比较元素，$4 新标签。
 */
export const RENAME_DOCUMENT_TAGS_SQL = `UPDATE doc_documents
SET props = jsonb_set(
      COALESCE(props, '{}'::jsonb),
      '{tags}',
      (
        SELECT COALESCE(jsonb_agg(replaced ORDER BY ord), '[]'::jsonb)
        FROM (
          SELECT
            CASE WHEN elem #>> '{}' = $3 THEN to_jsonb($4::text) ELSE elem END AS replaced,
            ord
          FROM jsonb_array_elements(COALESCE(props->'tags', '[]'::jsonb))
            WITH ORDINALITY AS tagged(elem, ord)
        ) tags
      ),
      true
    ),
    updated_at = now()
WHERE app_code = $1
  AND jsonb_exists(COALESCE(props->'tags', '[]'::jsonb), $2)`;

/** 分类列和正文标签一起改名。分类列用实体更新，标签数组用上面那条 SQL。 */
export async function renameDocumentTag(
  posts: Repository<ObjectLiteral>,
  appCode: string,
  from: string,
  to: string,
  categoryId: string | null,
): Promise<void> {
  await posts
    .createQueryBuilder()
    .update()
    .set({ category: to, categoryId, updatedAt: () => 'CURRENT_TIMESTAMP' })
    .where('app_code = :appCode AND category = :from', { appCode, from })
    .execute();
  await posts.query(RENAME_DOCUMENT_TAGS_SQL, [appCode, from, from, to]);
}

/** 分类列或正文标签里还用着这个 slug 的文章。 */
export async function findDocumentsUsingTag<T extends ObjectLiteral>(
  posts: Repository<T>,
  appCode: string,
  slug: string,
): Promise<T[]> {
  return posts
    .createQueryBuilder('post')
    .where('post.appCode = :appCode AND post.kind = :kind', { appCode, kind: 'article' })
    .andWhere(documentHasTagSql('slug'), { slug })
    .getMany();
}
