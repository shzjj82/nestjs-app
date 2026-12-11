import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import type { DocPost } from '../editor/post';
import { AGENTS_CLIENT, MQTT_PATTERNS } from '../mqtt/patterns';

/**
 * 文档变更后通知 agents 重建或删除索引，不阻塞写路径。
 * 可见范围不在这里算：agents 索引时会再问 wiki。
 */
@Injectable()
export class RagIndexNotify implements OnModuleInit {
  private readonly logger = new Logger(RagIndexNotify.name);

  constructor(@Inject(AGENTS_CLIENT) private readonly agents: ClientProxy) {}

  async onModuleInit() {
    await this.agents.connect();
  }

  index(post: DocPost) {
    this.emit(MQTT_PATTERNS.AGENTS_RAG_INDEX, {
      appCode: post.appCode,
      docId: post.id,
      slug: post.slug,
      title: post.title,
      summary: post.summary,
      body: post.body,
      authorId: post.authorId,
      teamId: post.teamId,
      visibility: post.visibility,
    });
  }

  remove(docId: string) {
    this.emit(MQTT_PATTERNS.AGENTS_RAG_DELETE, { docId });
  }

  /** 文档更新时去掉的附件：先按 source 清向量，再全量重建 */
  removeSources(keys: string[]) {
    const cleaned = [...new Set(keys.map((item) => item.trim()).filter(Boolean))];
    if (!cleaned.length) {
      return;
    }
    this.emit(MQTT_PATTERNS.AGENTS_RAG_DELETE_BY_SOURCE, { keys: cleaned });
  }

  private emit(pattern: string, payload: unknown) {
    this.agents.emit(pattern, payload).subscribe({
      error: (err: unknown) => {
        this.logger.warn(
          `rag emit ${pattern} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      },
    });
  }
}
