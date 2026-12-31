import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { ApiDoc, DocsHandleLogInterceptor, MQTT_PATTERNS, sharePattern, MQTT_GROUPS } from '@app/common';
import {
  asRecord,
  assertDocBodySize,
  assertMaxLength,
  DOC_COVER_URL_MAX,
  DOC_SLUG_MAX,
  DOC_TITLE_MAX,
  optionalString,
  optionalUuid,
  requiredString,
  requireUuid,
  rpcFail,
} from '@app/common';
import { resolveAppCode } from '@app/common';
import { isDocKind } from '@app/common';
import {
  isEditorJsDocument,
  normalizeTags,
  type DocPost,
  type EditorJsDocument,
  type DocKind,
} from '@app/common';
import { OpLogService } from '../oplog/op-log.service';
import { removedAttachmentKeys } from '@app/common';
import { DocumentRealtimePush } from './document-realtime-push';
import { DocumentsService } from './documents.service';
import { RagIndexNotify } from '@app/common';
import { TeamAccess } from './team-access';
import { TodoPageCleanup } from './todo-page-cleanup';
import { WorkspaceRead } from './workspace-read';
import {
  isTreeView,
  parseVisibility,
  resolveDocsListScope,
  type DocVisibility,
} from '@app/common';

@Controller()
@UseInterceptors(DocsHandleLogInterceptor)
export class DocumentsController {
  constructor(
    private readonly posts: DocumentsService,
    private readonly realtime: DocumentRealtimePush,
    private readonly teamAccess: TeamAccess,
    private readonly rag: RagIndexNotify,
    private readonly todoPages: TodoPageCleanup,
    private readonly workspace: WorkspaceRead,
    private readonly opLogs: OpLogService,
  ) {}

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_FIND_ALL))
  @ApiDoc({ name: '文档列表', description: 'scope 支持 public / feed / mine / all' })
  async findAll(payload: Record<string, unknown> = {}) {
    const appCode = resolveAppCode(payload);
    const privileged = payload._wikiPrivileged === true;
    const sessionAuthorId = authorAccountId(payload);
    const scope = resolveDocsListScope(payload);
    const tree = isTreeView(payload);

    if (scope === 'mine') {
      // mine 必须用户 JWT；仅 x-wiki-key 不能冒充「我的工作区」
      if (!sessionAuthorId) {
        rpcFail(401, 'UNAUTHORIZED');
      }
      const grants = await this.grants(payload);
      const posts = await this.posts.listWorkspaceTree(
        appCode,
        sessionAuthorId,
        grants.readable,
      );
      return { posts, total: posts.length };
    }

    if (scope === 'all') {
      if (!privileged) {
        rpcFail(401, 'UNAUTHORIZED');
      }
      if (tree) {
        // 全量工作区树（迁移/运维）；不按作者过滤
        const posts = await this.posts.listWorkspaceTree(appCode, undefined);
        return { posts, total: posts.length };
      }
      return this.listPage(payload, appCode, { visibilityFilter: 'any' });
    }

    if (scope === 'feed') {
      const grants = await this.grants(payload);
      return this.listPage(payload, appCode, {
        visibilityFilter: 'feed',
        viewerId: sessionAuthorId,
        readableTeamIds: grants.readable,
        authorId: optionalString(payload.authorId),
      });
    }

    // scope=public：已发布广场；结果不因是否带 JWT / wiki-key 而变
    return this.listPage(payload, appCode, {
      visibilityFilter: 'public-only',
      authorId: optionalString(payload.authorId),
    });
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_EFFECTIVE_SCOPE))
  @ApiDoc({ name: '文档有效可见范围', description: '检索索引用：祖先私有时按祖先归属标记' })
  async effectiveScope(payload: Record<string, unknown>) {
    return this.posts.effectiveScope(requireUuid(payload.docId, 'docId'));
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_FIND_ID))
  @ApiDoc({ name: '按 ID 查看文档', description: '工作区按 id 读取，含祖先链' })
  async findId(payload: Record<string, unknown>) {
    const post = await this.workspace.findById(payload, requireUuid(payload.id, 'id'));
    return {
      post,
      ancestors: await this.posts.listAncestors(post.id, true),
    };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_FIND_SLUG))
  @ApiDoc({ name: '文档详情', description: '按 slug 读取已发布文档' })
  async findSlug(payload: Record<string, unknown>) {
    const privileged = payload._wikiPrivileged === true;
    const sessionAuthorId = authorAccountId(payload);
    const grants = sessionAuthorId
      ? await this.grants(payload)
      : { readable: [] as string[], writable: [] as string[] };
    const forceAny = privileged && payload.mode === 'any';
    const mode: 'public' | 'feed' | 'any' = forceAny
      ? 'any'
      : sessionAuthorId
        ? 'feed'
        : 'public';
    const includePrivate = mode !== 'public';
    const appCode = resolveAppCode(payload);
    const post = await this.posts.findBySlug(
      appCode,
      requiredString(payload.slug, 'slug'),
      { mode, viewerId: sessionAuthorId, readableTeamIds: grants.readable },
    );
    if (!post) {
      rpcFail(404, 'NOT_FOUND');
    }
    const visibilityFilter =
      mode === 'any' ? 'any' : mode === 'feed' ? 'feed' : 'public-only';
    const [ancestors, { posts: siblings }, { posts: children }] =
      await Promise.all([
        this.posts.listAncestors(post.id, includePrivate),
        this.posts.list({
          appCode: post.appCode,
          docKind: post.kind,
          parentId: post.parentId ?? null,
          visibilityFilter,
          viewerId: sessionAuthorId,
          readableTeamIds: grants.readable,
          treeOrder: true,
        }),
        this.posts.list({
          appCode: post.appCode,
          docKind: post.kind,
          parentId: post.id,
          visibilityFilter,
          viewerId: sessionAuthorId,
          readableTeamIds: grants.readable,
          treeOrder: true,
        }),
      ]);
    return {
      post,
      ancestors,
      siblings,
      children: includePrivate
        ? children
        : children.filter((item) => item.visibility === 'public'),
    };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_CREATE))
  @ApiDoc({ name: '创建文档' })
  async create(payload: Record<string, unknown>) {
    const input = this.parseWrite(payload);
    const grants = await this.grants(payload);
    this.assertAssignableTeam(payload, input.teamId, grants.writable);
    const post = await this.posts.create(
      input,
      sessionAccountId(payload) ? grants.writable : undefined,
    );
    this.rag.index(post);
    void this.opLogs.writeFromPayload(payload, {
      action: 'document.create',
      resourceType: 'document',
      resourceId: post.id,
      title: post.title,
      payload: {
        slug: post.slug,
        kind: post.kind,
        visibility: post.visibility,
        parentId: post.parentId,
        teamId: post.teamId,
      },
    });
    void this.notifyChanged('created', post, payload);
    return { post };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_UPDATE))
  @ApiDoc({ name: '更新文档' })
  async update(payload: Record<string, unknown>) {
    const before = await this.requireInBiz(payload);
    const input = this.parseWrite(payload);
    const grants = await this.grants(payload);
    this.assertAssignableTeam(payload, input.teamId, grants.writable);
    const post = await this.posts.update(
      requireUuid(payload.id, 'id'),
      input,
      grants.writable,
    );
    if (!post) {
      rpcFail(404, 'NOT_FOUND');
    }
    // 正文里去掉的附件：先按 source 清向量，再全量重建
    this.rag.removeSources(removedAttachmentKeys(before.body, post.body));
    this.rag.index(post);
    void this.opLogs.writeFromPayload(payload, {
      action: 'document.update',
      resourceType: 'document',
      resourceId: post.id,
      title: post.title,
      payload: {
        slug: post.slug,
        visibility: post.visibility,
        titleChanged: before.title !== post.title,
        bodyChanged: before.body !== post.body,
      },
    });
    void this.notifyChanged('updated', post, payload, [before.teamId]);
    return { post };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_DELETE))
  @ApiDoc({ name: '删除文档', description: '删除文档及其子树，并级联清理关联 wiki 待办' })
  async remove(payload: Record<string, unknown>) {
    const id = requireUuid(payload.id, 'id');
    const before = await this.requireInBiz(payload);
    const grants = await this.grants(payload);
    // 删掉之后查不到祖先，先记下继承来的团队
    const teamIds = await this.posts.lineageTeamIds(before.id, before.teamId);
    const deletedIds = await this.posts.remove(
      id,
      authorAccountId(payload),
      grants.writable,
    );
    if (!deletedIds) {
      rpcFail(404, 'NOT_FOUND');
    }
    for (const pageId of deletedIds) {
      this.rag.remove(pageId);
    }
    this.todoPages.removeByPages(deletedIds);
    void this.opLogs.writeFromPayload(payload, {
      action: 'document.delete',
      resourceType: 'document',
      resourceId: id,
      title: before.title,
      payload: {
        slug: before.slug,
        deletedIds,
        deletedCount: deletedIds.length,
      },
    });
    const deletedAt = new Date(Math.max(Date.now(), before.version + 1));
    for (const deletedId of deletedIds) {
      void this.realtime.notify(
        'deleted',
        {
          ...before,
          id: deletedId,
          version: deletedAt.getTime(),
          updatedAt: deletedAt.toISOString(),
        },
        payload,
        teamIds,
      );
    }
    return null;
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_CHILDREN))
  @ApiDoc({ name: '创建子文档' })
  async createChild(payload: Record<string, unknown>) {
    await this.requireInBiz(payload);
    const grants = await this.grants(payload);
    const result = await this.posts.createLinkedChild(
      requireUuid(payload.id, 'id'),
      authorAccountId(payload),
      grants.writable,
    );
    this.rag.index(result.post as DocPost);
    this.rag.index(result.parent as DocPost);
    const child = result.post as DocPost;
    const parent = result.parent as DocPost;
    void this.opLogs.writeFromPayload(payload, {
      action: 'document.create_child',
      resourceType: 'document',
      resourceId: child.id,
      title: child.title,
      payload: {
        parentId: requireUuid(payload.id, 'id'),
        slug: child.slug,
      },
    });
    void this.notifyChanged('created', child, payload);
    void this.notifyChanged('updated', parent, payload);
    return result;
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_POST_REPARENT))
  @ApiDoc({ name: '移动文档', description: '调整父文档与排序' })
  async reparent(payload: Record<string, unknown>) {
    const before = await this.requireInBiz(payload);
    const grants = await this.grants(payload);
    const parentId = optionalUuid(payload.parentId, 'parentId') ?? null;
    const id = requireUuid(payload.id, 'id');
    const { movedIds, ...result } = await this.posts.reparent(
      id,
      parentId,
      authorAccountId(payload),
      grants.writable,
    );
    // 团队和祖先变了，检索的可见范围也要跟着更新
    for (const movedId of movedIds) {
      const moved = await this.posts.findById(movedId);
      if (moved) {
        this.rag.index(moved);
      }
    }
    void this.opLogs.writeFromPayload(payload, {
      action: 'document.reparent',
      resourceType: 'document',
      resourceId: id,
      title: result.child.title,
      payload: { parentId },
    });
    void this.notifyChanged('updated', result.child, payload, [before.teamId]);
    if (result.oldParent) {
      void this.notifyChanged('updated', result.oldParent, payload);
    }
    if (result.newParent) {
      void this.notifyChanged('updated', result.newParent, payload);
    }
    return result;
  }

  /** 推给作者和团队成员；旧的子页面可能没写 teamId，要沿祖先找团队。 */
  private async notifyChanged(
    action: 'created' | 'updated',
    post: DocPost,
    payload: Record<string, unknown>,
    extraTeamIds: readonly (string | null)[] = [],
  ) {
    const inherited =
      !post.teamId && post.parentId
        ? await this.posts.lineageTeamIds(post.id).catch(() => [])
        : [];
    await this.realtime.notify(action, post, payload, [...extraTeamIds, ...inherited]);
  }

  /** 按 id 操作的文档必须属于当前业务，否则按不存在处理 */
  private async requireInBiz(payload: Record<string, unknown>) {
    const post = await this.posts.findById(requireUuid(payload.id, 'id'));
    if (!post || post.appCode !== resolveAppCode(payload)) {
      rpcFail(404, 'NOT_FOUND');
    }
    return post;
  }

  private async listPage(
    payload: Record<string, unknown>,
    appCode: string,
    opts: {
      visibilityFilter: 'public-only' | 'feed' | 'any';
      viewerId?: string;
      readableTeamIds?: string[];
      authorId?: string;
    },
  ) {
    const docKind =
      typeof payload.kind === 'string' && isDocKind(payload.kind) ? payload.kind : undefined;
    const parentId =
      payload.parentId === 'null' || payload.parentId === null
        ? null
        : payload.parentId === undefined
          ? undefined
          : requireUuid(payload.parentId, 'parentId');
    const { posts, total } = await this.posts.list({
      appCode,
      type: optionalString(payload.type),
      docKind,
      parentId: parentId === undefined ? undefined : parentId,
      limit: Number(payload.limit) || undefined,
      page: Number(payload.page) || undefined,
      pageSize: Number(payload.pageSize) || undefined,
      visibilityFilter: opts.visibilityFilter,
      viewerId: opts.viewerId,
      readableTeamIds: opts.readableTeamIds,
      treeOrder: Boolean(docKind || parentId !== undefined),
      authorId: opts.authorId,
    });
    return {
      posts,
      total,
      page: Number(payload.page) || 1,
      pageSize: Number(payload.pageSize) || posts.length,
    };
  }

  private parseWrite(payload: Record<string, unknown>): {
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
    baseUpdatedAt?: Date;
    baseVersion?: number;
  } {
    const title = requiredString(payload.title, 'title');
    assertMaxLength(title, DOC_TITLE_MAX, 'title');
    const body = payload.body;
    if (!isEditorJsDocument(body)) {
      rpcFail(400, 'INVALID_BODY');
    }
    assertDocBodySize(body);
    const slug = optionalString(payload.slug);
    if (slug) {
      assertMaxLength(slug, DOC_SLUG_MAX, 'slug');
    }
    const coverUrl = optionalString(payload.coverUrl) ?? '';
    assertMaxLength(coverUrl, DOC_COVER_URL_MAX, 'coverUrl');
    const kind =
      typeof payload.kind === 'string' && isDocKind(payload.kind) ? payload.kind : undefined;
    return {
      appCode: resolveAppCode(payload),
      id: optionalString(payload.id),
      title,
      slug,
      type: optionalString(payload.type) ?? '',
      kind,
      parentId: optionalUuid(payload.parentId, 'parentId'),
      treeSort: typeof payload.treeSort === 'number' ? payload.treeSort : undefined,
      summary: optionalString(payload.summary) ?? '',
      coverUrl,
      props: asRecord(payload.props),
      tags: payload.tags === undefined ? undefined : normalizeTags(payload.tags),
      body,
      // 没传就留空：新建时默认私有，更新时保持原样
      visibility:
        payload.visibility === undefined
          ? undefined
          : parseVisibility(payload.visibility, 'private'),
      authorId: authorAccountId(payload),
      teamId: parseTeamId(payload.teamId),
      baseUpdatedAt: parseBaseUpdatedAt(payload.baseUpdatedAt),
      baseVersion: parseBaseVersion(payload.baseVersion),
    };
  }

  private async grants(payload: Record<string, unknown>) {
    const accountId = sessionAccountId(payload);
    const appCode = sessionAppCode(payload);
    if (!accountId || !appCode) {
      return { readable: [] as string[], writable: [] as string[] };
    }
    const items = await this.teamAccess.grants({
      accountId,
      appCode,
      bizCode: optionalString(payload._bizCode) ?? appCode,
    });
    return {
      readable: items.map((item) => item.teamId),
      writable: items
        .filter((item) => item.role === 'owner' || item.role === 'developer')
        .map((item) => item.teamId),
    };
  }

  /** 登录用户把文档挂到团队时，必须是该团队的拥有者或开发者。服务密钥不带账户时放行。 */
  private assertAssignableTeam(
    payload: Record<string, unknown>,
    teamId: string | null | undefined,
    writable: string[],
  ) {
    if (!teamId || !sessionAccountId(payload)) {
      return;
    }
    if (!writable.includes(teamId)) {
      rpcFail(403, 'FORBIDDEN');
    }
  }
}

/** 文档的作者、可见范围按登录账户。无会话时才接受调用方显式传入的 authorId（迁移或服务密钥）。 */
function authorAccountId(payload: Record<string, unknown>): string | undefined {
  const session = asRecord(payload._session);
  return optionalString(session.accountId) ?? optionalString(payload.authorId);
}

function sessionAccountId(payload: Record<string, unknown>): string | undefined {
  return optionalString(asRecord(payload._session).accountId);
}

function sessionAppCode(payload: Record<string, unknown>): string | undefined {
  return optionalString(payload._appCode) ?? optionalString(asRecord(payload._session).appId);
}

function parseBaseUpdatedAt(raw: unknown): Date | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const date = typeof raw === 'string' ? new Date(raw) : null;
  if (!date || Number.isNaN(date.getTime())) {
    rpcFail(400, 'baseUpdatedAt 无效');
  }
  return date;
}

/** 毫秒时间戳版本；无效时忽略，退回 baseUpdatedAt。 */
function parseBaseVersion(raw: unknown): number | undefined {
  const value =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? Number(raw)
        : NaN;
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
}

function parseTeamId(raw: unknown): string | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null || raw === '') {
    return null;
  }
  const value = String(raw).trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    rpcFail(400, 'teamId 无效');
  }
  return value;
}
