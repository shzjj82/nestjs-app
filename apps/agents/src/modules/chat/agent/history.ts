import type { AgentChatAttachment } from '@app/common';
import type { AgentChatMessage } from '../../../ai/agent-completions';
import type { ConversationMessageEntity } from '../../conversations/entity/message.entity';

/** 把已保存的对话还原成带思考和工具结果的请求历史。 */
export function replayAgentHistory(
  rows: ConversationMessageEntity[],
  options: { skipAssistantId?: string | null },
): AgentChatMessage[] {
  const messages: AgentChatMessage[] = [];
  for (const row of rows) {
    if (row.id === options.skipAssistantId) {
      continue;
    }
    if (row.role === 'user') {
      const content = row.content.trim().slice(0, 30000);
      if (!content && !row.attachments?.length) {
        continue;
      }
      messages.push(userMessage(content, row.attachments ?? []));
      continue;
    }
    const traceMessages = Array.isArray(row.trace?.messages) ? row.trace.messages : [];
    for (const item of traceMessages) {
      const restored = restoreMessage(item);
      if (restored) {
        messages.push(restored);
      }
    }
    const content = row.content.trim().slice(0, 30000);
    if (!content) {
      continue;
    }
    messages.push({
      role: 'assistant',
      content,
      reasoning_content: row.trace?.reasoning ?? '',
    });
  }
  return messages;
}

export function userMessage(
  content: string,
  attachments: AgentChatAttachment[],
): AgentChatMessage {
  const images = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'image' }> => item.kind === 'image')
    .map((item) => item.url)
    .filter((url) => /^https?:\/\//i.test(url))
    .slice(0, 6);
  const texts = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'text' }> => item.kind === 'text')
    .map((item) => `【附件：${item.name}】\n${item.text.slice(0, 50000)}`);
  const text = [content, ...texts].filter(Boolean).join('\n\n');
  if (!images.length) {
    return { role: 'user', content: text };
  }
  return {
    role: 'user',
    content: [
      { type: 'text', text },
      ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
    ],
  };
}

function restoreMessage(value: unknown): AgentChatMessage | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (row.role === 'tool' && typeof row.tool_call_id === 'string') {
    return {
      role: 'tool',
      tool_call_id: row.tool_call_id,
      content: String(row.content ?? '').slice(0, 16000),
    };
  }
  if (row.role === 'assistant') {
    const toolCalls = Array.isArray(row.tool_calls) ? row.tool_calls : undefined;
    return {
      role: 'assistant',
      content: String(row.content ?? ''),
      reasoning_content: String(row.reasoning_content ?? ''),
      ...(toolCalls ? { tool_calls: toolCalls as never } : {}),
    };
  }
  return null;
}
