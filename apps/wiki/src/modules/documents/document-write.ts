import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { CategoriesService } from '../categories/categories.service';
import {
  bodyHasBlocks,
  propsWithTags,
  resolveDocKind,
  rpcFail,
  starterArticleDocument,
  tagsFromProps,
  type DocKind,
  type DocPost,
  type DocVisibility,
  type EditorJsDocument,
} from '@app/common';
import { DocumentEntity } from '../../entities';
import { DocumentTree } from './document-tree';

export type WriteInput = {
  appCode: string;
  id?: string;
  title: string;
  slug?: string;
  type: string;
  kind?: DocKind;
  parentId?: string | null;
  treeSort?: number;
  summary: string;
  coverUrl: string;
  props?: Record<string, unknown>;
  tags?: string[];
  body: EditorJsDocument;
  visibility?: DocVisibility;
  authorId?: string | null;
  teamId?: string | null;
};

type DocWriteHost = {
  posts: Repository<DocumentEntity>;
  categories: CategoriesService;
  dataSource: DataSource;
  tree: DocumentTree;
  findById(id: string): Promise<DocPost | null>;
  assertCanWrite(
    post: DocPost,
    actorId: string | undefined,
    writableTeamIds?: readonly string[],
  ): Promise<void>;
};

export class DocumentWrite {
  constructor(private readonly host: DocWriteHost) {}

  async create(input: WriteInput): Promise<DocPost> {
    const appCode = input.appCode;
    const docKind = resolveDocKind(input.kind);
    const parentId = await this.host.tree.resolveParent(
      appCode,
      input.parentId,
    );
    const visibility = this.host.tree.resolveVisibility(
      parentId,
      input.visibility,
    );
    const rawTags =
      input.tags !== undefined
        ? tagsFromProps(propsWithTags({}, input.tags))
        : tagsFromProps(input.props);
    const tagSlugs = parentId
      ? rawTags
      : await this.host.categories.resolveExistingSlugs(appCode, rawTags);
    const fallbackType = '';
    const resolvedType = parentId
      ? input.type || fallbackType
      : tagSlugs[0] &&
          (await this.host.categories.findBySlug(appCode, tagSlugs[0]))
        ? tagSlugs[0]
        : ((await this.host.categories.findBySlug(appCode, input.type))?.slug ??
          fallbackType);
    const categoryRow = await this.host.categories.findBySlug(
      appCode,
      resolvedType,
    );
    const now = new Date();
    const id = isUuid(input.id) ? input.id : randomUUID();
    const slug = await this.host.tree.uniqueSlug(
      appCode,
      input.slug || input.title || docKind,
    );
    const props = parentId
      ? input.tags !== undefined
        ? propsWithTags(input.props, input.tags)
        : { ...(input.props ?? {}) }
      : propsWithTags(input.props, tagSlugs);
    await this.host.posts.save(
      this.host.posts.create({
        id,
        appCode,
        slug,
        title: input.title,
        kind: docKind,
        category: resolvedType,
        categoryId: categoryRow?.id ?? null,
        parentId,
        treeSort:
          typeof input.treeSort === 'number'
            ? input.treeSort
            : await this.host.tree.nextTreeSort(appCode, parentId, docKind),
        summary: input.summary,
        coverUrl: input.coverUrl,
        props,
        bodyFormat: 'editorjs',
        body: input.body as unknown as Record<string, unknown>,
        authorId: input.authorId ?? null,
        teamId: input.teamId ?? null,
        visibility,
        publishedAt: visibility === 'public' ? now : null,
      }),
    );
    const created = await this.host.findById(id);
    if (!created) {
      rpcFail(500, 'SERVER_ERROR');
    }
    return created;
  }

  async update(
    id: string,
    input: WriteInput,
    writableTeamIds?: readonly string[],
  ): Promise<DocPost | null> {
    const existing = await this.host.findById(id);
    if (!existing) {
      return null;
    }
    await this.host.assertCanWrite(
      existing,
      input.authorId ?? undefined,
      writableTeamIds,
    );
    // 旧文无作者时，首次由当前用户认领
    if (!existing.authorId && input.authorId) {
      existing.authorId = input.authorId;
    }
    const appCode = existing.appCode;
    const docKind = resolveDocKind(input.kind ?? existing.kind);
    let parentId = existing.parentId;
    if (input.parentId !== undefined) {
      parentId = await this.host.tree.resolveParent(appCode, input.parentId);
      if (parentId && (await this.host.tree.wouldCreateCycle(id, parentId))) {
        rpcFail(400, 'INVALID_PARENT');
      }
    }
    const visibility = this.host.tree.resolveVisibility(
      parentId,
      input.visibility ?? existing.visibility,
    );
    if (!bodyHasBlocks(input.body) && bodyHasBlocks(existing.body)) {
      rpcFail(400, 'EMPTY_BODY');
    }
    const now = new Date();
    let publishedAt = existing.publishedAt
      ? new Date(existing.publishedAt)
      : null;
    if (visibility === 'public') {
      if (!publishedAt) {
        publishedAt = now;
      }
    } else {
      publishedAt = null;
    }
    const baseProps = input.props ?? existing.props;
    const rawTags =
      input.tags !== undefined
        ? tagsFromProps(propsWithTags({}, input.tags))
        : tagsFromProps(baseProps);
    const tagSlugs = parentId
      ? rawTags
      : await this.host.categories.resolveExistingSlugs(appCode, rawTags);
    const props = parentId
      ? input.tags !== undefined
        ? propsWithTags(baseProps, input.tags)
        : { ...baseProps }
      : propsWithTags(baseProps, tagSlugs);
    const fallbackType = existing.type || '';
    const resolvedType = parentId
      ? input.type || fallbackType
      : tagSlugs[0] &&
          (await this.host.categories.findBySlug(appCode, tagSlugs[0]))
        ? tagSlugs[0]
        : ((await this.host.categories.findBySlug(appCode, input.type))?.slug ??
          fallbackType);
    const categoryRow = await this.host.categories.findBySlug(
      appCode,
      resolvedType,
    );
    await this.host.posts.update(
      { id },
      {
        slug: await this.host.tree.uniqueSlug(
          appCode,
          input.slug || input.title || existing.slug,
          id,
        ),
        title: input.title,
        kind: docKind,
        category: resolvedType,
        categoryId: categoryRow?.id ?? null,
        parentId,
        treeSort:
          typeof input.treeSort === 'number'
            ? input.treeSort
            : existing.treeSort,
        summary: input.summary,
        coverUrl: input.coverUrl,
        props: props as never,
        body: input.body as never,
        authorId: existing.authorId ?? input.authorId ?? null,
        ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
        visibility,
        publishedAt,
        updatedAt: () => 'CURRENT_TIMESTAMP',
      },
    );
    return this.host.findById(id);
  }

  async createLinkedChild(
    parentId: string,
    authorId?: string,
    writableTeamIds?: readonly string[],
  ) {
    return this.host.dataSource.transaction(async () => {
      const parent = await this.host.findById(parentId);
      if (!parent) {
        rpcFail(400, 'INVALID_PARENT');
      }
      await this.host.assertCanWrite(parent, authorId, writableTeamIds);
      const child = await this.create({
        appCode: parent.appCode,
        title: '无标题',
        type: parent.type,
        kind: parent.kind,
        parentId,
        summary: '',
        coverUrl: '',
        body: starterArticleDocument(),
        visibility: 'public',
        authorId: authorId ?? parent.authorId ?? null,
        teamId: parent.teamId,
      });
      const nextParent = await this.host.tree.appendPageLink(parentId, child);
      if (!nextParent) {
        rpcFail(400, 'INVALID_PARENT');
      }
      return { post: child, parent: nextParent };
    });
  }

  async reparent(
    childId: string,
    newParentId: string | null,
    actorId?: string,
    writableTeamIds?: readonly string[],
  ) {
    return this.host.dataSource.transaction(async () => {
      const child = await this.host.findById(childId);
      if (!child) {
        rpcFail(404, 'NOT_FOUND');
      }
      await this.host.assertCanWrite(child, actorId, writableTeamIds);
      if (newParentId) {
        const parent = await this.host.findById(newParentId);
        if (parent) {
          await this.host.assertCanWrite(parent, actorId, writableTeamIds);
        }
      }
      const resolvedParentId = await this.host.tree.resolveParent(
        child.appCode,
        newParentId,
      );
      if (
        resolvedParentId &&
        (await this.host.tree.wouldCreateCycle(childId, resolvedParentId))
      ) {
        rpcFail(400, 'INVALID_PARENT');
      }
      if ((child.parentId ?? null) === resolvedParentId) {
        return {
          child,
          oldParent: child.parentId
            ? await this.host.findById(child.parentId)
            : null,
          newParent: resolvedParentId
            ? await this.host.findById(resolvedParentId)
            : null,
        };
      }
      const oldParentId = child.parentId;
      if (oldParentId) {
        await this.host.tree.stripPageLink(oldParentId, childId);
      }
      const now = new Date();
      const visibility: DocVisibility = resolvedParentId
        ? 'public'
        : child.visibility;
      let publishedAt = child.publishedAt ? new Date(child.publishedAt) : null;
      if (visibility === 'public') {
        if (!publishedAt) {
          publishedAt = now;
        }
      } else {
        publishedAt = null;
      }
      await this.host.posts.update(
        { id: childId },
        {
          parentId: resolvedParentId,
          treeSort: await this.host.tree.nextTreeSort(
            child.appCode,
            resolvedParentId,
            'article',
          ),
          visibility,
          publishedAt,
          updatedAt: () => 'CURRENT_TIMESTAMP',
        },
      );
      const updatedChild = await this.host.findById(childId);
      if (!updatedChild) {
        rpcFail(404, 'NOT_FOUND');
      }
      let newParent = null;
      if (resolvedParentId) {
        newParent = await this.host.tree.appendPageLink(
          resolvedParentId,
          updatedChild,
        );
      }
      return {
        child: updatedChild,
        oldParent: oldParentId ? await this.host.findById(oldParentId) : null,
        newParent,
      };
    });
  }

  async remove(
    id: string,
    actorId?: string,
    writableTeamIds?: readonly string[],
  ): Promise<string[] | null> {
    return this.host.dataSource.transaction(async () => {
      const existing = await this.host.findById(id);
      if (!existing) {
        return null;
      }
      await this.host.assertCanWrite(existing, actorId, writableTeamIds);
      const ids = await this.host.tree.collectSubtree(id);
      if (existing.parentId) {
        await this.host.tree.stripPageLink(existing.parentId, id);
      }
      for (const itemId of [...ids].reverse()) {
        await this.host.posts.delete({ id: itemId });
      }
      return ids;
    });
  }
}

function isUuid(value?: string): value is string {
  return Boolean(
    value &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    ),
  );
}
