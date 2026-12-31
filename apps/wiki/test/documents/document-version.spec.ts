import { RpcException } from '@nestjs/microservices';
import type { DocPost } from '@app/common';
import { DocumentWrite } from '../../src/modules/documents/document-write';

function makePost(version: number): DocPost {
  const iso = new Date(version).toISOString();
  return {
    id: '11111111-1111-4111-8111-111111111111',
    appCode: 'wiki',
    slug: 'demo',
    title: '原始标题',
    type: 'life',
    kind: 'article',
    parentId: null,
    treeSort: 0,
    categoryName: 'life',
    categoryColor: '',
    categoryKind: 'article',
    summary: '',
    coverUrl: '',
    props: {},
    tags: [],
    bodyFormat: 'editorjs',
    authorId: 'acc-1',
    teamId: null,
    body: { blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'hello' } }] },
    visibility: 'private',
    publishedAt: null,
    createdAt: iso,
    updatedAt: iso,
    version,
  };
}

describe('DocumentWrite timestamp version', () => {
  function setup(existingVersion: number) {
    let current = makePost(existingVersion);
    const update = jest.fn(async (_criteria: unknown, patch: Record<string, unknown>) => {
      const nextDate = patch.updatedAt instanceof Date ? patch.updatedAt : new Date();
      current = {
        ...current,
        title: String(patch.title ?? current.title),
        updatedAt: nextDate.toISOString(),
        version: nextDate.getTime(),
      };
      return { affected: 1 };
    });

    const writer = new DocumentWrite({
      posts: { update } as never,
      categories: {
        resolveExistingSlugs: jest.fn(async () => []),
        findBySlug: jest.fn(async () => null),
      } as never,
      dataSource: {} as never,
      tree: {
        resolveParent: jest.fn(async () => null),
        wouldCreateCycle: jest.fn(async () => false),
        resolveVisibility: jest.fn((_parentId, v) => v),
        uniqueSlug: jest.fn(async () => 'demo'),
      } as never,
      findById: jest.fn(async () => current),
      assertCanWrite: jest.fn(async () => undefined),
    });

    return { writer, update };
  }

  it('baseVersion 与服务端时间戳不一致时抛出 409 VERSION_CONFLICT', async () => {
    const { writer, update } = setup(1767148905000);
    await expect(
      writer.update('11111111-1111-4111-8111-111111111111', {
        appCode: 'wiki',
        title: '旧版本覆盖',
        type: 'life',
        summary: '',
        coverUrl: '',
        body: { blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'stale' } }] },
        authorId: 'acc-1',
        baseVersion: 1767148900000,
      }),
    ).rejects.toThrow(RpcException);
    expect(update).not.toHaveBeenCalled();
  });

  it('baseVersion 匹配时允许更新并生成严格递增的新时间戳版本', async () => {
    const futureTs = Date.now() + 60_000;
    const { writer, update } = setup(futureTs);
    const saved = await writer.update('11111111-1111-4111-8111-111111111111', {
      appCode: 'wiki',
      title: '新标题',
      type: 'life',
      summary: '',
      coverUrl: '',
      body: { blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'updated' } }] },
      authorId: 'acc-1',
      baseVersion: futureTs,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(saved?.version).toBeGreaterThan(futureTs);
  });

  it('未传 baseVersion / baseUpdatedAt 时兼容外部 MCP 写入', async () => {
    const { writer, update } = setup(1767148905000);
    const saved = await writer.update('11111111-1111-4111-8111-111111111111', {
      appCode: 'wiki',
      title: 'AI 改写',
      type: 'life',
      summary: '',
      coverUrl: '',
      body: { blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'ai' } }] },
      authorId: 'acc-1',
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(saved?.title).toBe('AI 改写');
  });
});
