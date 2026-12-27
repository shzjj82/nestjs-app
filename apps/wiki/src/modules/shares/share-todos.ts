import { asRecord, optionalString, type EditorJsDocument } from '@app/common';

type SharedTodo = {
  id: string;
  remoteId: string;
  text: string;
  status: string;
  start: string;
  end: string;
  content?: string;
};

function isSyncedTodoBlock(block: { type?: unknown; data?: unknown }): boolean {
  const data = asRecord(block.data);
  return (
    block.type === 'todo' &&
    Boolean(optionalString(data.listId) || idsOf(data).length)
  );
}

export function hasSyncedTodos(body: EditorJsDocument): boolean {
  return (body.blocks ?? []).some(isSyncedTodoBlock);
}

/** 把待办内容写进对应的块，字段和编辑器的待办块一致。先按块里的 id 顺序，再接上同一列表的其余任务。 */
export function fillTodoBlocks(
  body: EditorJsDocument,
  todos: readonly unknown[],
): EditorJsDocument {
  const rows = todos
    .map(asRecord)
    .filter((row) => optionalString(row.id) && optionalString(row.title));
  return {
    ...body,
    blocks: (body.blocks ?? []).map((block) => {
      if (!isSyncedTodoBlock(block)) {
        return block;
      }
      const data = asRecord(block.data);
      const listId = optionalString(data.listId);
      const order = new Map(idsOf(data).map((id, index) => [id, index]));
      const rank = (row: Record<string, unknown>) =>
        order.get(String(row.id)) ?? order.size;
      const synced = rows
        .filter(
          (row) =>
            order.has(String(row.id)) ||
            (listId && asRecord(row.data).listId === listId),
        )
        .sort((a, b) => rank(a) - rank(b))
        .map(toSharedTodo);
      // 还没同步的任务本来就带着内容，留在后面
      const local = Array.isArray(data.items) ? (data.items as unknown[]) : [];
      return { ...block, data: { ...data, items: [...synced, ...local] } };
    }),
  };
}

function toSharedTodo(row: Record<string, unknown>): SharedTodo {
  const data = asRecord(row.data);
  const id = String(row.id);
  const content = optionalString(row.content);
  return {
    id,
    remoteId: id,
    text: String(row.title),
    status: optionalString(row.status) ?? 'pending',
    start: dayOf(data.start) || dayOf(row.startsAt),
    end: dayOf(data.end) || dayOf(row.dueAt),
    ...(content ? { content } : {}),
  };
}

function idsOf(data: Record<string, unknown>): string[] {
  return Array.isArray(data.ids)
    ? data.ids.filter((id): id is string => typeof id === 'string' && !!id)
    : [];
}

function dayOf(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
}
