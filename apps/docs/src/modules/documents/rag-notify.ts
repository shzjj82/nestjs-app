import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { AGENTS_CLIENT, MQTT_PATTERNS } from '@app/common';
import type { DocPost } from '@app/common';
import { DocumentsService } from './documents.service';

/** 文档变更后异步通知 agents 重建 / 删除 RAG 索引，不阻塞写路径 */
@Injectable()
export class RagNotify implements OnModuleInit {
  private readonly logger = new Logger('DocsRagNotify');

  constructor(
    @Inject(AGENTS_CLIENT) private readonly agents: ClientProxy,
    private readonly posts: DocumentsService,
  ) {}

  async onModuleInit() {
    await this.agents.connect();
  }

  /** 调用方不 await，所以这里必须自己兜住所有异常，不能让 Promise 变成未处理拒绝。 */
  async index(post: DocPost): Promise<void> {
    try {
      const scope = await this.effectiveScope(post);
      this.agents
        .emit(MQTT_PATTERNS.AGENTS_RAG_INDEX, {
          appCode: post.appCode,
          docId: post.id,
          slug: post.slug,
          title: post.title,
          summary: post.summary,
          body: post.body,
          authorId: scope.authorId,
          teamId: scope.teamId,
          visibility: scope.visibility,
        })
        .subscribe({
          error: (err: unknown) => {
            this.logger.warn(
              `rag index emit failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          },
        });
    } catch (err) {
      this.logger.warn(
        `rag index failed for ${post.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 可见范围由 wiki 统一判定（列表与索引必须一致），见 DocumentsService.effectiveScope。 */
  private async effectiveScope(post: DocPost): Promise<{
    visibility: string;
    authorId: string | null;
    teamId: string | null;
  }> {
    try {
      return await this.posts.effectiveScope(post.id);
    } catch (err) {
      this.logger.warn(
        `effective scope failed for ${post.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { visibility: 'private', authorId: post.authorId, teamId: post.teamId };
    }
  }

  remove(docId: string) {
    this.agents.emit(MQTT_PATTERNS.AGENTS_RAG_DELETE, { docId }).subscribe({
      error: (err: unknown) => {
        this.logger.warn(
          `rag delete emit failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      },
    });
  }

  /** 文档更新时去掉的附件：先按 source 清向量，再全量重建 */
  removeSources(keys: string[]) {
    const cleaned = [...new Set(keys.map((item) => item.trim()).filter(Boolean))];
    if (!cleaned.length) {
      return;
    }
    this.agents
      .emit(MQTT_PATTERNS.AGENTS_RAG_DELETE_BY_SOURCE, { keys: cleaned })
      .subscribe({
        error: (err: unknown) => {
          this.logger.warn(
            `rag deleteBySource emit failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        },
      });
  }
}
