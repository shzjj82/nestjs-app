import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { CategoriesService } from '../categories/categories.service';
import { rpcFail } from '@app/common';
import { resolveDocKind, type DocKind } from '@app/common';
import {
  normalizeEditorDocument,
  tagsFromProps,
  type Category,
  type CategoryKind,
  type DocPost,
  type DocPostListItem,
} from '@app/common';
import { DocumentEntity } from '../../entities';
import { DocumentTree } from './document-tree';
import { DocumentWrite, type WriteInput } from './document-write';
import { effectiveIndexScope } from '@app/common';
import {
  applyDocumentVisibility,
  applyWorkspaceAuthor,
  type VisibilityFilter,
} from './document-visibility';

const LIST_COLUMNS = [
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

@Injectable()
export class DocumentsService {
  private readonly tree: DocumentTree;
  private readonly writes: DocumentWrite;

  constructor(
    @InjectRepository(DocumentEntity)
    private readonly posts: Repository<DocumentEntity>,
    private readonly categories: CategoriesService,
    private readonly dataSource: DataSource,
  ) {
    this.tree = new DocumentTree(this.posts, (id) => this.findById(id));
    this.writes = new DocumentWrite({
      posts: this.posts,
      categories: this.categories,
      dataSource: this.dataSource,
      tree: this.tree,
      findById: (id) => this.findById(id),
      assertCanWrite: (post, actorId, teams) =>
        this.assertCanWrite(post, actorId, teams),
    });
  }

  async toPost(row: DocumentEntity): Promise<DocPost> {
    const categories = await this.categoryIndex(row.appCode);
    return {
      ...this.toListItem(row, categories),
      body: normalizeEditorDocument(row.body),
    };
  }

  private toListItem(
    row: DocumentEntity,
    categories: Map<string, Category>,
  ): DocPostListItem {
    const category = row.category ? categories.get(row.category) : undefined;
    const props = row.props ?? {};
    const fromProps = tagsFromProps(props);
    return {
      id: row.id,
      appCode: row.appCode,
      slug: row.slug,
      title: row.title,
      type: row.category,
      kind: resolveDocKind(row.kind),
      parentId: row.parentId,
      treeSort: row.treeSort,
      categoryName: category?.name ?? row.category,
      categoryColor: category?.color ?? '',
      categoryKind: category?.kind === 'article' ? 'article' : 'article',
      summary: row.summary,
      coverUrl: row.coverUrl,
      props: { ...props },
      tags:
        fromProps.length > 0 ? fromProps : row.category ? [row.category] : [],
      bodyFormat: row.bodyFormat || 'editorjs',
      authorId: row.authorId ?? null,
      teamId: row.teamId ?? null,
      visibility: row.visibility === 'public' ? 'public' : 'private',
      publishedAt: row.publishedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async categoryIndex(appCode: string): Promise<Map<string, Category>> {
    const rows = await this.categories.list(appCode);
    return new Map(rows.map((item) => [item.slug, item]));
  }

  private async mapList(
    appCode: string,
    rows: DocumentEntity[],
  ): Promise<DocPostListItem[]> {
    if (!rows.length) {
      return [];
    }
    const categories = await this.categoryIndex(appCode);
    return rows.map((row) => this.toListItem(row, categories));
  }

  async list(opts: {
    appCode: string;
    type?: string;
    kind?: CategoryKind;
    docKind?: DocKind;
    parentId?: string | null;
    limit?: number;
    page?: number;
    pageSize?: number;
    visibilityFilter: VisibilityFilter;
    /** feed：公开文 + 当前用户自己的私有文 + 所在团队的私有文 */
    viewerId?: string;
    readableTeamIds?: string[];
    treeOrder?: boolean;
    /** 按作者过滤文章 */
    authorId?: string;
    /** workspace：本人文章 + 无作者旧文（可认领） */
    authorScopedWorkspace?: boolean;
  }): Promise<{ posts: DocPostListItem[]; total: number }> {
    const qb = this.posts.createQueryBuilder('post');
    qb.andWhere('post.appCode = :appCode', { appCode: opts.appCode });
    if (opts.authorScopedWorkspace && opts.authorId) {
      // authorId 为空的是接账户归属前写的旧文，工作区暂时可见，编辑时会认领
      applyWorkspaceAuthor(qb, opts.authorId, opts.readableTeamIds);
    } else if (opts.authorId) {
      qb.andWhere('post.authorId = :authorId', { authorId: opts.authorId });
    }
    applyDocumentVisibility(
      qb,
      opts.visibilityFilter,
      opts.viewerId,
      opts.readableTeamIds,
    );
    if (opts.docKind) {
      qb.andWhere('post.kind = :docKind', { docKind: opts.docKind });
    }
    if (opts.parentId !== undefined) {
      if (opts.parentId === null) {
        qb.andWhere('post.parentId IS NULL');
      } else {
        qb.andWhere('post.parentId = :parentId', { parentId: opts.parentId });
      }
    }
    if (opts.type) {
      if (!(await this.categories.findBySlug(opts.appCode, opts.type))) {
        return { posts: [], total: 0 };
      }
      if (!opts.docKind) {
        qb.andWhere("post.kind = 'article'");
      }
      qb.andWhere(
        `(post.category = :typeSlug OR jsonb_exists(COALESCE(post.props, '{}'::jsonb) -> 'tags', :typeSlug))`,
        { typeSlug: opts.type },
      );
    } else if (opts.kind && !opts.docKind) {
      const slugs = await this.categories.listSlugs(opts.appCode, opts.kind);
      if (!slugs.length) {
        return { posts: [], total: 0 };
      }
      qb.andWhere('post.category IN (:...slugs)', { slugs });
      if (opts.kind === 'article') {
        qb.andWhere("post.kind = 'article'");
      }
    }
    const filtered = qb.clone();
    qb.select(LIST_COLUMNS).addSelect('COUNT(*) OVER()', 'full_count');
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
    return {
      posts: await this.mapList(opts.appCode, entities),
      total,
    };
  }

  async listWorkspaceTree(
    appCode: string,
    authorId?: string,
    readableTeamIds?: string[],
  ): Promise<DocPostListItem[]> {
    const { posts } = await this.list({
      appCode,
      visibilityFilter: 'any',
      treeOrder: true,
      authorId,
      authorScopedWorkspace: Boolean(authorId),
      readableTeamIds,
    });
    return posts;
  }

  /**
   * 作者、尚无作者的旧文，或这篇及祖先属于可写团队的文章，可以修改。
   * 无 actorId 时放行：仅服务密钥迁移/运维路径应走到这里；用户 JWT 路径必有 actorId。
   */
  assertArticleOwner(
    post: DocPost,
    actorId: string | undefined,
    writableTeamIds?: readonly string[],
    lineageTeamIds?: readonly string[],
  ): void {
    if (!actorId) {
      return;
    }
    if (!post.authorId || post.authorId === actorId) {
      return;
    }
    const teams = lineageTeamIds ?? (post.teamId ? [post.teamId] : []);
    if (teams.some((id) => writableTeamIds?.includes(id))) {
      return;
    }
    rpcFail(403, 'FORBIDDEN');
  }

  /** 这篇和祖先上的团队。同团队的文章对成员共享，子页面即使没再写 teamId 也算。 */
  async lineageTeamIds(
    postId: string,
    ownTeamId?: string | null,
  ): Promise<string[]> {
    const ids = new Set<string>();
    if (ownTeamId) {
      ids.add(ownTeamId);
    }
    for (const node of await this.tree.ancestorChain(postId)) {
      if (node.teamId) {
        ids.add(node.teamId);
      }
    }
    return [...ids];
  }

  private async assertCanWrite(
    post: DocPost,
    actorId: string | undefined,
    writableTeamIds?: readonly string[],
  ) {
    const lineage = await this.lineageTeamIds(post.id, post.teamId);
    this.assertArticleOwner(post, actorId, writableTeamIds, lineage);
  }

  async findBySlug(
    appCode: string,
    slug: string,
    opts: {
      mode: 'public' | 'feed' | 'any';
      viewerId?: string;
      readableTeamIds?: string[];
    },
  ): Promise<DocPost | null> {
    const row = await this.posts.findOne({ where: { appCode, slug } });
    if (!row) {
      return null;
    }
    const post = await this.toPost(row);
    if (opts.mode === 'any') {
      return post;
    }
    if (opts.mode === 'public') {
      if (
        post.visibility !== 'public' ||
        (await this.tree.hasPrivateAncestor(post.id))
      ) {
        return null;
      }
      return post;
    }
    // feed：私有仅本人可见；祖先私有且非本人则不可见
    const inTeam = Boolean(
      post.teamId && opts.readableTeamIds?.includes(post.teamId),
    );
    const visible =
      Boolean(opts.viewerId && post.authorId === opts.viewerId) || inTeam;
    if (post.visibility === 'private' && !visible) {
      return null;
    }
    if (
      await this.tree.hasPrivateAncestor(
        post.id,
        opts.viewerId,
        opts.readableTeamIds,
      )
    ) {
      return null;
    }
    return post;
  }

  async findById(id: string): Promise<DocPost | null> {
    const row = await this.posts.findOne({ where: { id } });
    return row ? this.toPost(row) : null;
  }

  /** 直接子页面，按树顺序。分享父页时用来冻结整棵子树。 */
  async listChildPosts(appCode: string, parentId: string): Promise<DocPost[]> {
    const rows = await this.posts.find({
      where: { appCode, parentId },
      order: { treeSort: 'ASC', createdAt: 'ASC' },
    });
    const posts: DocPost[] = [];
    for (const row of rows) {
      posts.push(await this.toPost(row));
    }
    return posts;
  }

  /**
   * 检索索引用的有效可见范围。规则在 effectiveIndexScope。
   * 只走祖先链那一条 SQL，不把祖先展开成列表项。
   */
  async effectiveScope(postId: string) {
    const row = await this.posts.findOne({ where: { id: postId } });
    if (!row) {
      return { visibility: 'private' as const, authorId: null, teamId: null };
    }
    return effectiveIndexScope(row, await this.tree.ancestorChain(postId));
  }

  async listAncestors(
    postId: string,
    includePrivate: boolean,
  ): Promise<DocPostListItem[]> {
    const chain = await this.tree.ancestorChain(postId);
    const ids: string[] = [];
    for (const node of chain) {
      if (!includePrivate && node.visibility === 'private') {
        break;
      }
      ids.push(node.id);
    }
    if (!ids.length) {
      return [];
    }
    const rows = await this.posts
      .createQueryBuilder('post')
      .select(LIST_COLUMNS)
      .where('post.id IN (:...ids)', { ids })
      .getMany();
    const appCode = rows[0]?.appCode;
    if (!appCode) {
      return [];
    }
    const items = await this.mapList(appCode, rows);
    const byId = new Map(items.map((item) => [item.id, item]));
    return [...ids].reverse().flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
  }

  create(input: WriteInput) {
    return this.writes.create(input);
  }

  update(id: string, input: WriteInput, writableTeamIds?: readonly string[]) {
    return this.writes.update(id, input, writableTeamIds);
  }

  createLinkedChild(
    parentId: string,
    authorId?: string,
    writableTeamIds?: readonly string[],
  ) {
    return this.writes.createLinkedChild(parentId, authorId, writableTeamIds);
  }

  reparent(
    childId: string,
    newParentId: string | null,
    actorId?: string,
    writableTeamIds?: readonly string[],
  ) {
    return this.writes.reparent(childId, newParentId, actorId, writableTeamIds);
  }

  remove(id: string, actorId?: string, writableTeamIds?: readonly string[]) {
    return this.writes.remove(id, actorId, writableTeamIds);
  }
}
