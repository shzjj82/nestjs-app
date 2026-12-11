export const RAG_HIT_SCORE = 0.5;

export type ChatIntent = 'chat' | 'knowledge' | 'todo';

const ABOUT_A_DOCUMENT = /这篇|这个文档|这篇文章|文档里|页面里|知识库|资料里|根据资料|文中/;
const OWN_TASK =
  /我的待办|我的任务|我的安排|待办列表|待办事项|未完成的?(?:任务|待办)|已完成的?(?:任务|待办)|进行中的?(?:任务|待办)|全部任务|所有任务|所有待办|(?:今天|明天|这周|本周).{0,8}(?:要做|做什么|的任务|的待办|的安排)|(?:有哪些|有什么|还有什么|还有哪些).{0,8}(?:任务|待办)|截止|到期/;
const CHITCHAT_OR_REWRITE = /^(?:你好|嗨|在吗|谢谢|早上好|晚上好)|帮我(?:写|改|润色|翻译|续写)|改写|润色/;

/** 关键词退路。聊天选路已改为工具调用，生产路径不再使用。 */
export function classifyChatIntent(query: string): ChatIntent {
  const text = query.trim();
  if (!text) {
    return 'chat';
  }
  if (ABOUT_A_DOCUMENT.test(text)) {
    return 'knowledge';
  }
  if (OWN_TASK.test(text) || /待办/.test(text)) {
    return 'todo';
  }
  if (CHITCHAT_OR_REWRITE.test(text)) {
    return 'chat';
  }
  return 'knowledge';
}

/** 已完成、全部、未完成用不同状态；默认只取还没做完的。 */
export function todoStatusFilter(query: string): string {
  if (/已完成|做完/.test(query)) {
    return 'done';
  }
  if (/全部任务|所有待办|所有任务/.test(query)) {
    return 'pending,in_progress,done';
  }
  return 'pending,in_progress';
}

/** 用户点名要资料以外的定义，而不是在问知识库里怎么写。 */
export function asksForOutsideDefinition(query: string): boolean {
  return /网上|网络上|互联网|业界|社区说法|通用定义|通常怎么定义|一般怎么定义|通常的定义|一般的定义/.test(
    query,
  );
}
