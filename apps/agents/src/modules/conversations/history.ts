import type { AgentChatRole } from '@app/common';
import {
  CHAT_HISTORY_LIMIT,
  sanitizeChatHistory,
  type NormalizedMessage,
} from '../chat/messages';

export const CONVERSATION_HISTORY_LIMIT = CHAT_HISTORY_LIMIT;

export function compareConversationMessages(
  left: { createdAt: Date; role: AgentChatRole; id: string },
  right: { createdAt: Date; role: AgentChatRole; id: string },
): number {
  const byTime = left.createdAt.getTime() - right.createdAt.getTime();
  if (byTime) {
    return byTime;
  }
  if (left.role !== right.role) {
    return left.role === 'user' ? -1 : 1;
  }
  return left.id.localeCompare(right.id);
}

/**
 * 有库历史时只把本轮最后一条 user 接在后面，避免客户端复述整段造成重复；
 * 新会话则沿用客户端 messages（可含本地草稿历史）。
 */
export function mergeConversationHistory(
  history: NormalizedMessage[],
  incoming: NormalizedMessage[],
): NormalizedMessage[] {
  if (!incoming.length) {
    return sanitizeChatHistory(history);
  }
  if (!history.length) {
    return sanitizeChatHistory(incoming);
  }
  const lastUser = [...incoming].reverse().find((item) => item.role === 'user');
  if (!lastUser) {
    return sanitizeChatHistory(history);
  }
  return sanitizeChatHistory([...history, lastUser]);
}
