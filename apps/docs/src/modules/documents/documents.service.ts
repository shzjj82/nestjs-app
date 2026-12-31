import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { CategoriesService } from '../categories/categories.service';
import { isUuid, rpcFail } from '@app/common';
import { resolveDocKind, type DocKind } from '@app/common';
import {
  loadDocumentList,
  loadDocumentsByIds,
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
import {
  applyDocumentVisibility,
  applyWorkspaceAuthor,
  type VisibilityFilter,
} from './document-visibility';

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
      assertArticleOwner: (post, actorId, teams) =>
        this.assertArticleOwner(post, actorId, teams),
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
      version: row.updatedAt.getTime(),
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
    const found = await loadDocumentList(this.posts, opts, {
      restrictVisibility: (qb) =>
        applyDocumentVisibility(
          qb,
          opts.visibilityFilter,
          opts.viewerId,
          opts.readableTeamIds,
        ),
      restrictWorkspaceAuthor: applyWorkspaceAuthor,
      categoryExists: async (appCode, slug) =>
        Boolean(await this.categories.findBySlug(appCode, slug)),
      slugsForKind: (appCode, kind) => this.categories.listSlugs(appCode, kind),
    });
    return {
      posts: await this.mapList(opts.appCode, found.rows),
      total: found.total,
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
   * 文章仅作者（或尚无 authorId 的旧数据）可改。
   * 无 actorId 时放行：仅服务密钥迁移/运维路径应走到这里；用户 JWT 路径必有 actorId。
   */
  assertArticleOwner(
    post: DocPost,
    actorId: string | undefined,
    writableTeamIds?: readonly string[],
  ): void {
    if (!actorId) {
      return;
    }
    if (!post.authorId || post.authorId === actorId) {
      return;
    }
    if (post.teamId && writableTeamIds?.includes(post.teamId)) {
      return;
    }
    rpcFail(403, 'FORBIDDEN');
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
    if (!isUuid(id)) {
      rpcFail(400, 'id 无效');
    }
    const row = await this.posts.findOne({ where: { id } });
    return row ? this.toPost(row) : null;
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
    const rows = await loadDocumentsByIds(this.posts, ids);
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
