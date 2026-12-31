import { Injectable, Logger } from '@nestjs/common';
import {
  WIKI_BIZ_CODE,
  asRecord,
  notifyTopic,
  optionalString,
  publishMqttJson,
  type DocPost,
} from '@app/common';
import { TeamsService } from '../teams/teams.service';

export type DocumentRealtimeAction = 'created' | 'updated' | 'deleted';

export interface DocumentRealtimeItem {
  id: string;
  title: string;
  parentId: string | null;
  teamId: string | null;
  version: number;
  updatedAt: string;
  actorId: string | null;
  clientId: string | null;
}

export interface DocumentRealtimeEvent {
  kind: 'document';
  action: DocumentRealtimeAction;
  item: DocumentRealtimeItem;
}

/**
 * 文档变更后向 MQTT `notify/{bizCode}/{userId}` 推送实时事件，
 * 复用网关已有的 `/wiki/notifications/socket` 连接送达前端编辑器。
 */
@Injectable()
export class DocumentRealtimePush {
  private readonly logger = new Logger(DocumentRealtimePush.name);

  constructor(private readonly teams: TeamsService) {}

  async notify(
    action: DocumentRealtimeAction,
    post: Pick<DocPost, 'id' | 'title' | 'parentId' | 'teamId' | 'authorId' | 'updatedAt' | 'version'>,
    payload: Record<string, unknown>,
    extraTeamIds: readonly (string | null | undefined)[] = [],
  ): Promise<void> {
    const session = asRecord(payload._session);
    const bizCode =
      optionalString(payload._bizCode) ??
      optionalString(session.bizCode) ??
      WIKI_BIZ_CODE;
    const actorId = optionalString(session.accountId) ?? optionalString(payload.authorId) ?? null;
    const actorUserId = optionalString(session.userId) ?? null;
    const clientId = optionalString(payload.clientId) ?? null;

    const userIds = await this.collectRecipients({
      actorUserId,
      authorId: post.authorId,
      teamIds: [post.teamId, ...extraTeamIds],
    });
    if (!userIds.length) {
      return;
    }

    const version =
      typeof post.version === 'number' && Number.isFinite(post.version) && post.version > 0
        ? Math.trunc(post.version)
        : Date.now();
    const event: DocumentRealtimeEvent = {
      kind: 'document',
      action,
      item: {
        id: post.id,
        title: post.title,
        parentId: post.parentId ?? null,
        teamId: post.teamId ?? null,
        version,
        updatedAt: post.updatedAt || new Date(version).toISOString(),
        actorId,
        clientId,
      },
    };

    await Promise.all(
      userIds.map(async (userId) => {
        try {
          await publishMqttJson(notifyTopic(bizCode, userId), event);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'publish failed';
          this.logger.warn(`文档实时推送失败 ${post.id} -> ${userId}: ${message}`);
        }
      }),
    );
  }

  private async collectRecipients(input: {
    actorUserId: string | null;
    authorId: string | null;
    teamIds: readonly (string | null | undefined)[];
  }): Promise<string[]> {
    const recipients = new Set<string>();
    if (input.actorUserId) {
      recipients.add(input.actorUserId);
    }

    const accountIds = new Set<string>();
    if (input.authorId) {
      accountIds.add(input.authorId);
    }

    const uniqueTeamIds = [
      ...new Set(input.teamIds.filter((id): id is string => Boolean(id))),
    ];
    for (const teamId of uniqueTeamIds) {
      try {
        const members = await this.teams.memberAccountIds(teamId);
        for (const accountId of members) {
          accountIds.add(accountId);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`查询团队成员失败 ${teamId}: ${message}`);
      }
    }

    if (accountIds.size > 0) {
      try {
        const resolved = await this.teams.resolveUserIds([...accountIds]);
        for (const userId of resolved) {
          recipients.add(userId);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`映射接收人 userId 失败: ${message}`);
      }
    }

    return [...recipients];
  }
}
