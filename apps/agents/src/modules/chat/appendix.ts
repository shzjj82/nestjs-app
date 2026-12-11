import type { ChatTodo } from '../rag/rag-port';

export type WebHit = { title: string; url: string; content: string };

export function todoListAppendix(items: ChatTodo[], available: boolean): string {
  if (!available) {
    return '【我的待办】\n待办列表暂时没有取到。不要编造任务。';
  }
  if (!items.length) {
    return '【我的待办】\n没有符合条件的待办。';
  }
  const lines = ['【我的待办】'];
  for (const item of items) {
    const title = item.title.trim();
    if (!title) {
      continue;
    }
    const range = item.dueAt ? `，截止 ${item.dueAt.slice(0, 10)}` : '';
    lines.push(`- ${todoStatusLabel(item.status)}：${title}${range}`);
    const detail = item.content.trim();
    if (detail) {
      lines.push(detail);
    }
  }
  return lines.join('\n');
}

function todoStatusLabel(status: string): string {
  switch (status) {
    case 'in_progress':
      return '进行中';
    case 'done':
      return '已完成';
    case 'cancelled':
      return '已终止';
    default:
      return '未开始';
  }
}

export function webResultsAppendix(hits: WebHit[]): string {
  if (!hits.length) {
    return '';
  }
  const blocks = hits.map((item, index) => {
    const body = item.content ? `\n${item.content}` : '';
    const title = item.title.replace(/[\[\]]/g, '').trim() || item.url;
    return `### [${index + 1}] [${title}](${item.url})${body}`;
  });
  return `【网上结果】\n${blocks.join('\n\n')}`;
}
