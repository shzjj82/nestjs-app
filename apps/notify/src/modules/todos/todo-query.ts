import { Repository } from 'typeorm';
import { TodoEntity } from './entity/todo.entity';
import { TodoEventEntity } from './entity/todo-event.entity';
import type { CanonicalTodoStatus } from './todo-status';

/** 列表壳 kind=list 不是任务。铃铛和待办栏只看任务，缺省旧数据也算任务。 */
const TASK_ONLY = `(todo.data->>'kind' IS NULL OR todo.data->>'kind' <> 'list')`;

const ON_PAGE = `(todo.data->>'pageId' = :pageId OR COALESCE(todo.data->'page'->>'id', '') = :pageId)`;

const OPEN_STATUSES = ['pending', 'in_progress', 'open'];

export function expandStatusQuery(statuses: CanonicalTodoStatus[]): string[] {
  const set = new Set<string>(statuses);
  if (set.has('pending')) {
    set.add('open');
  }
  return [...set];
}

export async function listMineTodos(
  todos: Repository<TodoEntity>,
  opts: {
    bizCode: string;
    userId: string;
    statuses?: CanonicalTodoStatus[];
    pageId?: string;
    skip: number;
    take: number;
  },
): Promise<[TodoEntity[], number]> {
  const qb = todos
    .createQueryBuilder('todo')
    .where('todo.biz_code = :bizCode', { bizCode: opts.bizCode })
    .andWhere('todo.user_id = :userId', { userId: opts.userId })
    .andWhere(TASK_ONLY)
    .orderBy('todo.created_at', 'DESC')
    .skip(opts.skip)
    .take(opts.take);
  if (opts.pageId) {
    qb.andWhere(ON_PAGE, { pageId: opts.pageId });
  }
  if (opts.statuses?.length) {
    qb.andWhere('todo.status IN (:...statuses)', {
      statuses: expandStatusQuery(opts.statuses),
    });
  }
  return qb.getManyAndCount();
}

export async function countOpenTodos(
  todos: Repository<TodoEntity>,
  opts: { bizCode: string; userId: string },
): Promise<number> {
  return todos
    .createQueryBuilder('todo')
    .where('todo.biz_code = :bizCode', { bizCode: opts.bizCode })
    .andWhere('todo.user_id = :userId', { userId: opts.userId })
    .andWhere('todo.status IN (:...statuses)', { statuses: OPEN_STATUSES })
    .andWhere(TASK_ONLY)
    .getCount();
}

export async function listTodoEvents(
  events: Repository<TodoEventEntity>,
  opts: { todoId: string; bizCode: string; action?: string; skip: number; take: number },
): Promise<[TodoEventEntity[], number]> {
  const qb = events
    .createQueryBuilder('e')
    .where('e.todo_id = :todoId', { todoId: opts.todoId })
    .andWhere('e.biz_code = :bizCode', { bizCode: opts.bizCode })
    .orderBy('e.created_at', 'DESC')
    .skip(opts.skip)
    .take(opts.take);
  if (opts.action) {
    qb.andWhere('e.action = :action', { action: opts.action });
  }
  return qb.getManyAndCount();
}

/** 一篇页面上的任务，不含列表壳，不按用户过滤。 */
export async function listTodosOnPage(
  todos: Repository<TodoEntity>,
  opts: { bizCode: string; pageId: string },
): Promise<TodoEntity[]> {
  return todos
    .createQueryBuilder('todo')
    .where('todo.biz_code = :bizCode', { bizCode: opts.bizCode })
    .andWhere(`todo.source = 'wiki'`)
    .andWhere(TASK_ONLY)
    .andWhere(ON_PAGE, { pageId: opts.pageId })
    .orderBy('todo.created_at', 'ASC')
    .take(100)
    .getMany();
}
