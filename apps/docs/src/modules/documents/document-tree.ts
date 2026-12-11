import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import {
  ANCESTOR_CHAIN_SQL,
  appendPageLinkBlock,
  privateAncestorBlocks,
  rpcFail,
  stripPageLinkBlock,
  type DocKind,
  type DocPost,
  type DocVisibility,
} from '@app/common';
import { DocumentEntity } from '../../entities';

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
    const kids = await this.posts.find({ where: { parentId: rootId } });
    const nested = await Promise.all(
      kids.map((kid) => this.collectSubtree(kid.id)),
    );
    return [rootId, ...nested.flat()];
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
      { body: body as never, updatedAt: () => 'CURRENT_TIMESTAMP' },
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
      { body: body as never, updatedAt: () => 'CURRENT_TIMESTAMP' },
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

  ancestorChain(postId: string) {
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
