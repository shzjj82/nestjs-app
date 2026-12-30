import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import {
  loadCachedTeamIds,
  MQTT_PATTERNS,
  readTeamIdsGeneration,
  storeTeamIdsIfCurrent,
} from '@app/common';
import { asRecord, optionalString } from '@app/common';
import type Redis from 'ioredis';
import { ragTodoFromRecord, type RagTodo } from './text/todo-text';
import type { ChatTodo } from './rag-port';
import type { IndexPayload } from './payload';

/** 问 wiki 这篇文档的有效可见范围。问不到就按不可见处理。 */
export async function effectiveIndexScope(
  wiki: ClientProxy,
  logger: Logger,
  input: IndexPayload,
): Promise<{ visibility: string; authorId: string | null; teamId: string | null }> {
  try {
    const raw = await lastValueFrom(
      wiki
        .send(MQTT_PATTERNS.WIKI_POST_EFFECTIVE_SCOPE, {
          docId: input.docId,
          _bizCode: input.appCode,
        })
        .pipe(timeout(8000)),
    );
    const data = asRecord(raw);
    const visibility = data.visibility === 'public' ? 'public' : 'private';
    return {
      visibility,
      authorId: optionalString(data.authorId) ?? null,
      teamId: optionalString(data.teamId) ?? null,
    };
  } catch (err) {
    logger.warn(
      `effective scope unavailable for ${input.docId}, treat as private: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return {
      visibility: 'private',
      authorId: input.authorId,
      teamId: input.teamId,
    };
  }
}

/** 页面上已同步的待办。失败时只索引正文里还没同步的条目。 */
export async function pageTodosForIndex(
  wiki: ClientProxy,
  logger: Logger,
  input: IndexPayload,
): Promise<RagTodo[]> {
  if (input.appCode !== 'wiki') {
    return [];
  }
  try {
    const raw = await lastValueFrom(
      wiki
        .send<{ items?: unknown[] }>(MQTT_PATTERNS.WIKI_TODOS_FOR_INDEX, {
          pageId: input.docId,
          _bizCode: input.appCode,
        })
        .pipe(timeout(8000)),
    );
    return (raw?.items ?? [])
      .map((item) => ragTodoFromRecord(item))
      .filter((item): item is RagTodo => Boolean(item));
  } catch (err) {
    logger.warn(
      `page todos unavailable for ${input.docId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

export async function listTodosForChat(
  wiki: ClientProxy,
  logger: Logger,
  input: { payload: unknown; status: string; pageId?: string },
): Promise<{ available: boolean; items: ChatTodo[] }> {
  try {
    const raw = await lastValueFrom(
      wiki
        .send<{ items?: unknown[] }>(MQTT_PATTERNS.WIKI_TODO_LIST, {
          ...asRecord(input.payload),
          status: input.status,
          page: 1,
          pageSize: 30,
          ...(input.pageId ? { pageId: input.pageId } : {}),
        })
        .pipe(timeout(4000)),
    );
    const items = (raw?.items ?? [])
      .map((item) => ragTodoFromRecord(item))
      .filter((item): item is ChatTodo => Boolean(item));
    return { available: true, items };
  } catch (err) {
    logger.warn(`chat todos unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return { available: false, items: [] };
  }
}

export async function readableTeamIds(
  wiki: ClientProxy,
  redis: Redis,
  input: { accountId: string; appCode: string; bizCode: string },
): Promise<string[]> {
  const cached = await loadCachedTeamIds(redis, input);
  if (cached !== null) {
    return cached;
  }
  const seenGen = await readTeamIdsGeneration(redis, input);
  try {
    const raw = await lastValueFrom(
      wiki
        .send<{ items?: Array<{ teamId?: string }> }>(MQTT_PATTERNS.WIKI_TEAM_MEMBERSHIPS, input)
        .pipe(timeout(8000)),
    );
    const ids = (raw?.items ?? [])
      .map((item) => optionalString(item.teamId))
      .filter((id): id is string => Boolean(id));
    await storeTeamIdsIfCurrent(redis, input, ids, seenGen);
    return ids;
  } catch {
    return [];
  }
}
