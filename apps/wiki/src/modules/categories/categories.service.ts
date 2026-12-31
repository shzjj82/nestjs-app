import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { isUuid, rpcFail } from '@app/common';
import { CategoryEntity, DocumentEntity } from '../../entities';
import {
  findDocumentsUsingTag,
  nextCategorySort,
  normalizeTags,
  propsWithTags,
  renameDocumentTag,
  tagsFromProps,
  validateTagName,
  validateTagSlug,
  type Category,
  type CategoryKind,
} from '@app/common';

const CATEGORY_CACHE_TTL_MS = 30_000;

@Injectable()
export class CategoriesService {
  private readonly listCache = new Map<
    string,
    { expiresAt: number; items: Category[] }
  >();
  private readonly inflight = new Map<string, Promise<Category[]>>();

  constructor(
    @InjectRepository(CategoryEntity)
    private readonly categories: Repository<CategoryEntity>,
    @InjectRepository(DocumentEntity)
    private readonly posts: Repository<DocumentEntity>,
  ) {}

  private invalidate(appCode: string) {
    this.listCache.delete(appCode);
    this.inflight.delete(appCode);
  }

  toCategory(row: CategoryEntity): Category {
    return {
      id: row.id,
      appCode: row.appCode,
      slug: row.slug,
      name: row.name,
      hint: row.hint,
      color: row.color,
      kind: row.kind === 'article' ? 'article' : 'article',
      nav: row.nav,
      sort: row.sort,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(appCode: string): Promise<Category[]> {
    const now = Date.now();
    const hit = this.listCache.get(appCode);
    if (hit && hit.expiresAt > now) {
      return [...hit.items];
    }
    let pending = this.inflight.get(appCode);
    if (!pending) {
      pending = this.categories
        .find({
          where: { appCode },
          order: { sort: 'ASC', createdAt: 'ASC' },
        })
        .then((rows) => {
          const items = rows.map((row) => this.toCategory(row));
          this.listCache.set(appCode, {
            expiresAt: Date.now() + CATEGORY_CACHE_TTL_MS,
            items,
          });
          return items;
        })
        .finally(() => {
          this.inflight.delete(appCode);
        });
      this.inflight.set(appCode, pending);
    }
    return [...(await pending)];
  }

  async listSlugs(appCode: string, kind: CategoryKind): Promise<string[]> {
    return (await this.list(appCode))
      .filter((item) => item.kind === kind)
      .map((item) => item.slug);
  }

  async findById(id: string): Promise<Category | null> {
    if (!isUuid(id)) {
      rpcFail(400, 'id 无效');
    }
    const row = await this.categories.findOne({ where: { id } });
    return row ? this.toCategory(row) : null;
  }

  async findBySlug(appCode: string, slug: string): Promise<Category | null> {
    const row = await this.categories.findOne({ where: { appCode, slug } });
    return row ? this.toCategory(row) : null;
  }

  async findByName(appCode: string, name: string): Promise<Category | null> {
    const key = name.trim().toLocaleLowerCase();
    if (!key) {
      return null;
    }
    return (
      (await this.list(appCode)).find(
        (item) =>
          item.name.toLocaleLowerCase() === key ||
          item.slug.toLocaleLowerCase() === key,
      ) ?? null
    );
  }

  async resolveExistingSlugs(
    appCode: string,
    labels: string[],
  ): Promise<string[]> {
    const out: string[] = [];
    for (const label of normalizeTags(labels)) {
      const existing =
        (await this.findBySlug(appCode, label)) ??
        (await this.findByName(appCode, label));
      if (existing) {
        out.push(existing.slug);
      }
    }
    return normalizeTags(out);
  }

  async create(input: {
    appCode: string;
    id?: string;
    name: string;
    slug?: string;
    hint?: string;
    color: string;
    kind: CategoryKind;
    nav?: boolean;
    sort?: number;
  }): Promise<Category> {
    const nameCheck = validateTagName(input.name);
    if (!nameCheck.ok) {
      rpcFail(400, `TAG_NAME_INVALID:${nameCheck.error}`);
    }
    const slugCheck = validateTagSlug(input.slug ?? '', { allowEmpty: true });
    if (!slugCheck.ok) {
      rpcFail(400, `TAG_SLUG_INVALID:${slugCheck.error}`);
    }
    if (await this.findByName(input.appCode, nameCheck.value)) {
      rpcFail(409, 'TAG_NAME_EXISTS');
    }
    const slug = await this.uniqueSlug(
      input.appCode,
      slugCheck.value || nameCheck.value,
    );
    let sort = input.sort;
    if (typeof sort !== 'number') {
      sort = await nextCategorySort(this.categories, input.appCode);
    }
    const saved = await this.categories.save(
      this.categories.create({
        id: isUuid(input.id) ? input.id : randomUUID(),
        appCode: input.appCode,
        slug,
        name: nameCheck.value,
        hint: input.hint?.trim() ?? '',
        color: input.color,
        kind: input.kind,
        nav: input.nav === true,
        sort,
      }),
    );
    this.invalidate(input.appCode);
    return this.toCategory(saved);
  }

  async update(
    id: string,
    input: {
      appCode?: string;
      name: string;
      slug?: string;
      hint?: string;
      color: string;
      kind: CategoryKind;
      nav?: boolean;
      sort?: number;
    },
  ): Promise<Category | null> {
    if (!isUuid(id)) {
      rpcFail(400, 'id 无效');
    }
    const existing = await this.categories.findOne({ where: { id } });
    if (!existing) {
      return null;
    }
    const appCode = existing.appCode;
    const nameCheck = validateTagName(input.name);
    if (!nameCheck.ok) {
      rpcFail(400, `TAG_NAME_INVALID:${nameCheck.error}`);
    }
    const slugCheck = validateTagSlug(input.slug ?? '', { allowEmpty: true });
    if (!slugCheck.ok) {
      rpcFail(400, `TAG_SLUG_INVALID:${slugCheck.error}`);
    }
    const dup = await this.findByName(appCode, nameCheck.value);
    if (dup && dup.id !== id) {
      rpcFail(409, 'TAG_NAME_EXISTS');
    }
    const oldSlug = existing.slug;
    const slug = await this.uniqueSlug(
      appCode,
      slugCheck.value || nameCheck.value,
      id,
    );
    existing.slug = slug;
    existing.name = nameCheck.value;
    existing.hint = input.hint?.trim() ?? '';
    existing.color = input.color;
    existing.kind = input.kind;
    if (input.nav !== undefined) {
      existing.nav = input.nav;
    }
    existing.sort = typeof input.sort === 'number' ? input.sort : existing.sort;
    await this.categories.save(existing);
    this.invalidate(appCode);
    if (slug !== oldSlug) {
      await this.renameSlugOnPosts(appCode, oldSlug, slug);
    }
    return this.findById(id);
  }

  async remove(id: string): Promise<boolean> {
    const existing = await this.findById(id);
    if (!existing) {
      return false;
    }
    await this.detachFromPosts(existing.appCode, existing.slug);
    await this.categories.delete({ id });
    this.invalidate(existing.appCode);
    if (!(await this.listSlugs(existing.appCode, 'article')).length) {
      await this.create({
        appCode: existing.appCode,
        name: '未分类',
        slug: 'uncategorized',
        hint: '',
        color: 'neutral',
        kind: 'article',
        nav: false,
      });
    }
    return true;
  }

  private async uniqueSlug(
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
        .slice(0, 40);
      return value || randomUUID().slice(0, 8);
    };
    let slug = slugify(base);
    let i = 2;
    for (;;) {
      const row = await this.categories.findOne({ where: { appCode, slug } });
      if (!row || row.id === excludeId) {
        return slug;
      }
      slug = `${slugify(base)}-${i}`;
      i += 1;
    }
  }

  private async renameSlugOnPosts(appCode: string, from: string, to: string) {
    const next = await this.findBySlug(appCode, to);
    await renameDocumentTag(this.posts, appCode, from, to, next?.id ?? null);
  }

  private async detachFromPosts(appCode: string, slug: string) {
    const cats = await this.list(appCode);
    const bySlug = new Map(cats.map((item) => [item.slug, item]));
    const fallback =
      cats.find((item) => item.slug !== slug && item.kind === 'article')
        ?.slug ?? 'uncategorized';
    const fallbackRow = bySlug.get(fallback) ?? null;
    const rows = await findDocumentsUsingTag(this.posts, appCode, slug);
    if (!rows.length) {
      return;
    }
    for (const row of rows) {
      const tags = tagsFromProps(row.props);
      const nextTags = tags.filter((tag) => tag !== slug);
      const nextSlug =
        row.category === slug
          ? (nextTags[0] ?? fallback)
          : bySlug.has(row.category)
            ? row.category
            : (nextTags[0] ?? fallback);
      const nextCat = bySlug.get(nextSlug) ?? fallbackRow;
      row.category = nextSlug;
      row.categoryId = nextCat?.id ?? null;
      row.props = propsWithTags(row.props, nextTags);
    }
    await this.posts.save(rows);
  }
}
