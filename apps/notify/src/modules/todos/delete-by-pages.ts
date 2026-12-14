import { Repository } from 'typeorm';
import { TodoEntity } from '../../entities';

/** 一篇或多篇页面被删时，清掉挂在这些 pageId 上的 wiki 待办。 */
export const DELETE_WIKI_TODOS_BY_PAGES_SQL = `
DELETE FROM nt_todos
WHERE biz_code = $1
  AND source = 'wiki'
  AND (
    data->>'pageId' = ANY($2::text[])
    OR COALESCE(data->'page'->>'id', '') = ANY($2::text[])
  )
RETURNING id, biz_code AS "bizCode", user_id AS "userId"
`;

export type DeletedWikiTodo = { id: string; bizCode: string; userId: string };

export async function deleteWikiTodosByPages(
  todos: Repository<TodoEntity>,
  bizCode: string,
  pageIds: string[],
): Promise<DeletedWikiTodo[]> {
  const rows = await todos.query(DELETE_WIKI_TODOS_BY_PAGES_SQL, [
    bizCode,
    pageIds,
  ]);
  return Array.isArray(rows) ? (rows as DeletedWikiTodo[]) : [];
}
