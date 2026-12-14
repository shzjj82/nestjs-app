import { ObjectLiteral, Repository, SelectQueryBuilder } from 'typeorm';
import type { CategoryKind } from './category';
import type { DocKind } from './doc-kinds';

/** 列表只取展示列。正文留在详情查询里。 */
export const DOCUMENT_LIST_COLUMNS = [
  'post.id',
  'post.appCode',
  'post.slug',
  'post.title',
  'post.kind',
  'post.category',
  'post.categoryId',
  'post.parentId',
  'post.treeSort',
  'post.summary',
  'post.coverUrl',
  'post.props',
  'post.bodyFormat',
  'post.authorId',
  'post.teamId',
  'post.visibility',
  'post.publishedAt',
  'post.createdAt',
  'post.updatedAt',
];

export type DocumentListOptions = {
  appCode: string;
  type?: string;
  kind?: CategoryKind;
  docKind?: DocKind;
  parentId?: string | null;
  limit?: number;
  page?: number;
  pageSize?: number;
  viewerId?: string;
  readableTeamIds?: string[];
  treeOrder?: boolean;
  authorId?: string;
  authorScopedWorkspace?: boolean;
};

export type DocumentListScope<T extends ObjectLiteral> = {
  restrictVisibility(qb: SelectQueryBuilder<T>): void;
  restrictWorkspaceAuthor(
    qb: SelectQueryBuilder<T>,
    authorId: string,
    readableTeamIds?: string[],
  ): void;
  categoryExists(appCode: string, slug: string): Promise<boolean>;
  slugsForKind(appCode: string, kind: CategoryKind): Promise<string[]>;
};

/**
 * 文档列表的查询条件集中在这里。
 * 可见范围由调用方传入，wiki 和 docs 的子树规则不同。
 * 分类不存在或该类型没有分类时返回空列表，不再继续查库。
 */
export async function loadDocumentList<T extends ObjectLiteral>(
  posts: Repository<T>,
  opts: DocumentListOptions,
  scope: DocumentListScope<T>,
): Promise<{ rows: T[]; total: number }> {
  const qb = posts.createQueryBuilder('post');
  qb.andWhere('post.appCode = :appCode', { appCode: opts.appCode });
  applyAuthor(qb, opts, scope);
  scope.restrictVisibility(qb);
  applyKind(qb, opts.docKind);
  applyParent(qb, opts.parentId);
  if (!(await applyCategory(qb, opts, scope))) {
    return { rows: [], total: 0 };
  }
  return readPage(qb, opts);
}

function applyAuthor<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  opts: DocumentListOptions,
  scope: DocumentListScope<T>,
): void {
  if (opts.authorScopedWorkspace && opts.authorId) {
    scope.restrictWorkspaceAuthor(qb, opts.authorId, opts.readableTeamIds);
    return;
  }
  if (opts.authorId) {
    qb.andWhere('post.authorId = :authorId', { authorId: opts.authorId });
  }
}

function applyKind<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  docKind?: DocKind,
): void {
  if (docKind) {
    qb.andWhere('post.kind = :docKind', { docKind });
  }
}

function applyParent<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  parentId: string | null | undefined,
): void {
  if (parentId === undefined) {
    return;
  }
  if (parentId === null) {
    qb.andWhere('post.parentId IS NULL');
    return;
  }
  qb.andWhere('post.parentId = :parentId', { parentId });
}

async function applyCategory<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  opts: DocumentListOptions,
  scope: DocumentListScope<T>,
): Promise<boolean> {
  if (opts.type) {
    if (!(await scope.categoryExists(opts.appCode, opts.type))) {
      return false;
    }
    if (!opts.docKind) {
      qb.andWhere("post.kind = 'article'");
    }
    qb.andWhere(documentHasTagSql('typeSlug'), { typeSlug: opts.type });
    return true;
  }
  if (opts.kind && !opts.docKind) {
    const slugs = await scope.slugsForKind(opts.appCode, opts.kind);
    if (!slugs.length) {
      return false;
    }
    qb.andWhere('post.category IN (:...slugs)', { slugs });
    if (opts.kind === 'article') {
      qb.andWhere("post.kind = 'article'");
    }
  }
  return true;
}

async function readPage<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  opts: DocumentListOptions,
): Promise<{ rows: T[]; total: number }> {
  const filtered = qb.clone();
  qb.select(DOCUMENT_LIST_COLUMNS).addSelect('COUNT(*) OVER()', 'full_count');
  if (opts.treeOrder) {
    qb.orderBy('post.treeSort', 'ASC').addOrderBy('post.createdAt', 'ASC');
  } else {
    qb.orderBy('post.publishedAt', 'DESC', 'NULLS LAST').addOrderBy(
      'post.createdAt',
      'DESC',
    );
  }
  let offset = 0;
  if (opts.pageSize && opts.pageSize > 0) {
    const pageSize = Math.min(Math.floor(opts.pageSize), 100);
    const page = Math.max(1, Math.floor(opts.page ?? 1));
    offset = (page - 1) * pageSize;
    qb.take(pageSize).skip(offset);
  } else if (opts.limit && opts.limit > 0) {
    qb.take(Math.min(opts.limit, 100));
  }
  const { entities, raw } = await qb.getRawAndEntities();
  let total = entities.length
    ? Number(raw[0]?.full_count ?? entities.length)
    : 0;
  if (!entities.length && offset > 0) {
    total = await filtered.getCount();
  }
  return { rows: entities, total };
}

/** 按祖先链上的 id 取列表列，调用方再按链的顺序排。 */
export async function loadDocumentsByIds<T extends ObjectLiteral>(
  posts: Repository<T>,
  ids: string[],
): Promise<T[]> {
  if (!ids.length) {
    return [];
  }
  return posts
    .createQueryBuilder('post')
    .select(DOCUMENT_LIST_COLUMNS)
    .where('post.id IN (:...ids)', { ids })
    .getMany();
}

/** 分类 slug 或 props.tags 里出现该标签。参数名由调用方指定，避免和同一条查询里的其他绑定冲突。 */
export function documentHasTagSql(param: string): string {
  return `(post.category = :${param} OR jsonb_exists(COALESCE(post.props->'tags', '[]'::jsonb), :${param}))`;
}
