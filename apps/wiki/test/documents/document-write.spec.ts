import { RpcException } from '@nestjs/microservices';
import type { DocPost } from '@app/common';
import {
  DocumentTree,
  SUBTREE_IDS_SQL,
} from '../../src/modules/documents/document-tree';
import {
  DocumentWrite,
  type WriteInput,
} from '../../src/modules/documents/document-write';

const ME = 'me';
const OTHER = 'other';
const BASE = '2026-12-27T03:00:00.123Z';
const BODY = { blocks: [{ type: 'paragraph', data: { text: '正文' } }] };

type Row = Pick<
  DocPost,
  'id' | 'parentId' | 'authorId' | 'teamId' | 'visibility'
>;

function row(id: string, extra: Partial<Row> = {}): Row {
  return {
    id,
    parentId: null,
    authorId: ME,
    teamId: null,
    visibility: 'private',
    ...extra,
  };
}

function setup(rows: Row[], affected = 1) {
  const byId = new Map(
    rows.map((item) => [
      item.id,
      {
        appCode: 'wiki',
        slug: item.id,
        title: item.id,
        type: '',
        kind: 'article',
        treeSort: 0,
        summary: '',
        coverUrl: '',
        props: {},
        tags: [],
        body: BODY,
        publishedAt: null,
        createdAt: BASE,
        updatedAt: BASE,
        ...item,
      } as unknown as DocPost,
    ]),
  );
  const ancestors = (id: string) => {
    const chain: DocPost[] = [];
    let current = byId.get(byId.get(id)?.parentId ?? '');
    while (current) {
      chain.push(current);
      current = byId.get(current.parentId ?? '');
    }
    return chain;
  };
  const subtree = (id: string): Array<{ id: string }> => {
    const out: Array<{ id: string }> = [];
    const visit = (cur: string) => {
      if (!byId.has(cur)) return;
      out.push({ id: cur });
      for (const item of byId.values()) {
        if (item.parentId === cur) visit(item.id);
      }
    };
    visit(id);
    return out;
  };
  const update = jest.fn(
    async (where: { id: unknown }, patch: Partial<DocPost>) => {
      const ids =
        typeof where.id === 'string'
          ? [where.id]
          : (where.id as { value: string[] }).value;
      const { updatedAt: _now, ...rest } = patch;
      if (affected) {
        for (const id of ids) Object.assign(byId.get(id) as DocPost, rest);
      }
      return { affected };
    },
  );
  const posts = {
    create: (value: DocPost) => value,
    save: async (value: DocPost) =>
      void byId.set(value.id, { ...value, updatedAt: BASE }),
    update,
    query: async (sql: string, [id]: string[]) =>
      sql === SUBTREE_IDS_SQL ? subtree(id) : ancestors(id),
    find: async ({
      where,
    }: {
      where: { parentId?: string; id?: { value: string[] } };
    }) =>
      [...byId.values()].filter((item) =>
        where.id
          ? where.id.value.includes(item.id)
          : item.parentId === where.parentId,
      ),
    findOne: async ({ where }: { where: { id?: string } }) =>
      (where.id && byId.get(where.id)) || null,
    createQueryBuilder: () => {
      const qb = {
        select: () => qb,
        andWhere: () => qb,
        getRawOne: async () => ({ n: '0' }),
      };
      return qb;
    },
  };
  const findById = async (id: string) => {
    const found = byId.get(id);
    return found ? { ...found } : null;
  };
  const tree = new DocumentTree(posts as never, findById);
  const writes = new DocumentWrite({
    posts: posts as never,
    categories: {
      resolveExistingSlugs: async () => [],
      findBySlug: async () => null,
    } as never,
    dataSource: { transaction: (run: () => unknown) => run() } as never,
    tree,
    findById,
    assertCanWrite: async (post, actorId, teams) => {
      const team = await tree.effectiveTeamId(post);
      if (
        actorId &&
        post.authorId !== actorId &&
        !(team && teams?.includes(team))
      ) {
        throw new RpcException({ status: 403, message: 'FORBIDDEN' });
      }
    },
  });
  return { writes, byId, update };
}

function input(extra: Partial<WriteInput> = {}): WriteInput {
  return {
    appCode: 'wiki',
    title: '标题',
    type: '',
    summary: '',
    coverUrl: '',
    body: BODY,
    authorId: ME,
    ...extra,
  };
}

async function failure(run: Promise<unknown>) {
  const err = await run.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(err).toBeInstanceOf(RpcException);
  return (err as RpcException).getError();
}

const CONFLICT = {
  status: 409,
  message: 'VERSION_CONFLICT',
  code: 'VERSION_CONFLICT',
};

describe('document version check', () => {
  it('rejects a save based on an older version without writing', async () => {
    const { writes, update } = setup([row('a')]);
    const base = new Date('2026-12-27T02:59:59.000Z');
    expect(
      await failure(writes.update('a', input({ baseUpdatedAt: base }))),
    ).toEqual(CONFLICT);
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects when someone else saves between the read and the write', async () => {
    const { writes } = setup([row('a')], 0);
    const run = writes.update('a', input({ baseUpdatedAt: new Date(BASE) }));
    expect(await failure(run)).toEqual(CONFLICT);
  });

  it('accepts the current version, and old clients that send none', async () => {
    const { writes } = setup([row('a')]);
    await writes.update(
      'a',
      input({ title: '一', baseUpdatedAt: new Date(BASE) }),
    );
    const saved = await writes.update('a', input({ title: '二' }));
    expect(saved?.title).toBe('二');
  });
});

describe('document visibility', () => {
  it('keeps the stored value when none is sent, and defaults new pages to private', async () => {
    const { writes } = setup([row('a', { visibility: 'public' })]);
    expect((await writes.update('a', input()))?.visibility).toBe('public');
    expect((await writes.create(input())).visibility).toBe('private');
  });

  it('does not publish a page moved out of a private parent', async () => {
    const rows = () => [
      row('p'),
      row('c', { parentId: 'p', visibility: 'public' }),
    ];
    const moved = await setup(rows()).writes.reparent('c', null, ME, []);
    expect(moved.child.visibility).toBe('private');
    const saved = await setup(rows()).writes.update(
      'c',
      input({ parentId: null }),
    );
    expect(saved?.visibility).toBe('private');
  });
});

describe('document team', () => {
  const tree = () => [
    row('team', { teamId: 'A' }),
    row('mine'),
    row('c', { parentId: 'mine', visibility: 'public' }),
    row('grand', { parentId: 'c', visibility: 'public' }),
  ];

  it('gives a new child its parent team, including through ancestors', async () => {
    const { writes } = setup([
      row('team', { teamId: 'A' }),
      row('mid', { parentId: 'team' }),
    ]);
    expect(
      (await writes.create(input({ parentId: 'mid' }), ['A'])).teamId,
    ).toBe('A');
  });

  it('refuses to create under a page the user cannot edit', async () => {
    const { writes } = setup([row('team', { teamId: 'A', authorId: OTHER })]);
    expect(
      await failure(writes.create(input({ parentId: 'team' }), [])),
    ).toMatchObject({ status: 403 });
  });

  it('moves the whole subtree into the new team and back out', async () => {
    const { writes, byId } = setup(tree());
    const into = await writes.reparent('c', 'team', ME, ['A']);
    expect(into.movedIds).toEqual(['c', 'grand']);
    expect([byId.get('c')?.teamId, byId.get('grand')?.teamId]).toEqual([
      'A',
      'A',
    ]);
    await writes.reparent('c', null, ME, ['A']);
    expect(byId.get('c')?.teamId).toBe('A');
    await writes.reparent('c', 'mine', ME, ['A']);
    expect([byId.get('c')?.teamId, byId.get('grand')?.teamId]).toEqual([
      null,
      null,
    ]);
  });

  it('does not take pages written by someone else out of the team', async () => {
    const { writes, byId } = setup([
      row('mine'),
      row('c', { teamId: 'A' }),
      row('grand', { parentId: 'c', teamId: 'A', authorId: OTHER }),
    ]);
    expect(
      await failure(writes.reparent('c', 'mine', ME, ['A'])),
    ).toMatchObject({ status: 403 });
    expect(byId.get('c')?.teamId).toBe('A');
  });
});
