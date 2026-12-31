import { randomUUID } from 'crypto';
import { In, Repository } from 'typeorm';
import {
  ANCESTOR_CHAIN_SQL,
  appendPageLinkBlock,
  privateAncestorBlocks,
  rpcFail,
  stripPageLinkBlock,
  type AncestorNode,
  type DocKind,
  type DocPost,
  type DocVisibility,
} from '@app/common';
import { DocumentEntity } from '../../entities';

/** 从 rootId 往下收整棵子树的 id（含自己），深度封顶 64。 */
export const SUBTREE_IDS_SQL = `WITH RECURSIVE sub AS (
  SELECT id, 1 AS depth
  FROM doc_documents
  WHERE id = $1
  UNION ALL
  SELECT d.id, sub.depth + 1
  FROM doc_documents d
  INNER JOIN sub ON d.parent_id = sub.id
  WHERE sub.depth < 64
)
SELECT id FROM sub`;

/** 文档树：父子、slug、祖先可见性。读写都走这里，避免堆在服务类里。 */
export class DocumentTree {
  constructor(
    private readonly posts: Repository<DocumentEntity>,
    private readonly findById: (id: string) => Promise<DocPost | null>,
  ) {}

  resolveVisibility(
    parentId: string | null,
    input?: DocVisibility,
  ): DocVisibility {
    if (parentId) {
      return 'public';
    }
    return input ?? 'private';
  }

  async collectSubtree(rootId: string): Promise<string[]> {
    if (typeof this.posts.query === 'function') {
      const rows = (await this.posts.query(SUBTREE_IDS_SQL, [
        rootId,
      ])) as Array<{ id: string }>;
      if (rows.length) {
        return Array.from(new Set(rows.map((row) => row.id)));
      }
      return [rootId];
    }
    const kids = await this.posts.find({ where: { parentId: rootId } });
    const nested = await Promise.all(
      kids.map((kid) => this.collectSubtree(kid.id)),
    );
    return [rootId, ...nested.flat()];
  }

  /** 页面所在的团队：自己写了就用自己的，否则取最近一个有团队的祖先。 */
  async effectiveTeamId(
    post: Pick<DocPost, 'id' | 'teamId'>,
  ): Promise<string | null> {
    if (post.teamId) {
      return post.teamId;
    }
    const chain = await this.ancestorChain(post.id);
    return chain.find((node) => node.teamId)?.teamId ?? null;
  }

  /** 子页面跟着换团队。同时更新时间，让正开着这些页面的编辑器先取最新版再保存。 */
  async assignTeam(ids: string[], teamId: string | null) {
    if (!ids.length) {
      return;
    }
    await this.posts.update(
      { id: In(ids) },
      { teamId, updatedAt: () => 'CURRENT_TIMESTAMP' },
    );
  }

  /** 这些页面里有没有别人写的。没有作者的旧文不算。 */
  async hasOtherAuthor(ids: string[], actorId: string): Promise<boolean> {
    const rows = await this.posts.find({ where: { id: In(ids) } });
    return rows.some((row) => row.authorId && row.authorId !== actorId);
  }

  async appendPageLink(
    parentId: string,
    child: Pick<DocPost, 'id' | 'slug' | 'title'>,
  ) {
    const parent = await this.findById(parentId);
    if (!parent) {
      return null;
    }
    const body = appendPageLinkBlock(parent.body, child);
    if (!body) {
      return parent;
    }
    await this.posts.update(
      { id: parentId },
      { body: body as never, updatedAt: nextVersionDate(parent) },
    );
    return this.findById(parentId);
  }

  async stripPageLink(parentId: string, childId: string) {
    const parent = await this.findById(parentId);
    if (!parent) {
      return;
    }
    const body = stripPageLinkBlock(parent.body, childId);
    if (!body) {
      return;
    }
    await this.posts.update(
      { id: parentId },
      { body: body as never, updatedAt: nextVersionDate(parent) },
    );
  }

  async resolveParent(appCode: string, parentId: string | null | undefined) {
    if (!parentId) {
      return null;
    }
    const parent = await this.findById(parentId);
    if (!parent || parent.appCode !== appCode) {
      rpcFail(400, 'INVALID_PARENT');
    }
    return parent.id;
  }

  async wouldCreateCycle(pageId: string, newParentId: string) {
    if (pageId === newParentId) {
      return true;
    }
    if (typeof this.posts.query === 'function') {
      const chain = await this.ancestorChain(newParentId);
      return chain.some((node) => node.id === pageId);
    }
    let current: string | null = newParentId;
    const seen = new Set<string>();
    while (current) {
      if (current === pageId || seen.has(current)) {
        return true;
      }
      seen.add(current);
      const row = await this.posts.findOne({ where: { id: current } });
      current = row?.parentId ?? null;
    }
    return false;
  }

  async uniqueSlug(
    appCode: string,
    base: string,
    excludeId?: string,
  ): Promise<string> {
    const slugify = (input: string) => {
      const value = input
        .trim()
        .toLowerCase()
        .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60);
      return value || randomUUID().slice(0, 8);
    };
    let slug = slugify(base);
    let i = 2;
    for (;;) {
      const row = await this.posts.findOne({ where: { appCode, slug } });
      if (!row || row.id === excludeId) {
        return slug;
      }
      slug = `${slugify(base)}-${i}`;
      i += 1;
    }
  }

  async nextTreeSort(
    appCode: string,
    parentId: string | null,
    docKind?: DocKind,
  ) {
    const qb = this.posts
      .createQueryBuilder('post')
      .select('COALESCE(MAX(post.treeSort), -1)', 'n')
      .andWhere('post.appCode = :appCode', { appCode });
    if (parentId) {
      qb.andWhere('post.parentId = :parentId', { parentId });
    } else {
      qb.andWhere('post.kind = :docKind AND post.parentId IS NULL', {
        docKind: docKind ?? 'article',
      });
    }
    const raw = await qb.getRawOne<{ n: string }>();
    return Number(raw?.n ?? -1) + 1;
  }

  ancestorChain(postId: string): Promise<AncestorNode[]> {
    return this.posts.query(ANCESTOR_CHAIN_SQL, [postId]);
  }

  async hasPrivateAncestor(
    postId: string,
    viewerId?: string,
    readableTeamIds?: readonly string[],
  ) {
    const chain = await this.ancestorChain(postId);
    return privateAncestorBlocks(chain, viewerId, readableTeamIds);
  }
}

/** 保证每次写入的毫秒时间戳版本严格大于上一版 */
export function nextVersionDate(
  previous: Pick<DocPost, 'updatedAt' | 'version'>,
): Date {
  const prev = Number.isFinite(previous.version)
    ? previous.version
    : new Date(previous.updatedAt).getTime();
  return new Date(Math.max(Date.now(), (Number.isFinite(prev) ? prev : 0) + 1));
}
