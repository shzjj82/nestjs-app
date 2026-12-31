import type { AgentChatAttachment } from '@app/common';
import type { AgentChatMessage, AgentToolCall } from '../../../ai/agent-completions';
import type { ConversationMessageEntity } from '../../conversations/entity/message.entity';

const CANCELLED_TOOL_CONTENT = '用户已取消这次操作。';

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
    const rawTrace = Array.isArray(row.trace?.messages) ? row.trace.messages : [];
    const restored = restoreTraceMessages(rawTrace, { patchDangling: true });
    messages.push(...restored);

    const content = row.content.trim().slice(0, 30000);
    if (!content) {
      if (restored.length) {
        messages.push({
          role: 'assistant',
          content: '已取消。',
          reasoning_content: '',
        });
      }
      continue;
    }
    const finalReasoning =
      typeof row.trace?.finalReasoning === 'string'
        ? row.trace.finalReasoning
        : restored.length
          ? ''
          : (row.trace?.reasoning ?? '');
    messages.push({
      role: 'assistant',
      content,
      reasoning_content: finalReasoning,
    });
  }
  return messages;
}

/** 还原 trace.messages；需要时自动为缺失结果的悬空 tool_calls 补上已取消的 tool 消息。 */
export function restoreTraceMessages(
  raw: unknown[],
  options: { patchDangling?: boolean } = {},
): AgentChatMessage[] {
  const patchDangling = options.patchDangling !== false;
  const out: AgentChatMessage[] = [];
  let openToolIds: string[] = [];

  const flushOpen = () => {
    if (!patchDangling || !openToolIds.length) {
      openToolIds = [];
      return;
    }
    for (const id of openToolIds) {
      out.push({
        role: 'tool',
        tool_call_id: id,
        content: CANCELLED_TOOL_CONTENT,
      });
    }
    openToolIds = [];
  };

  for (const item of raw) {
    const restored = restoreMessage(item);
    if (!restored) {
      continue;
    }
    if (restored.role === 'tool') {
      openToolIds = openToolIds.filter((id) => id !== restored.tool_call_id);
      out.push(restored);
      continue;
    }
    flushOpen();
    out.push(restored);
    if (restored.role === 'assistant' && restored.tool_calls?.length) {
      openToolIds = restored.tool_calls
        .map((call) => call.id)
        .filter((id): id is string => Boolean(id));
    }
  }
  flushOpen();
  return out;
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
  if (row.role === 'tool' && typeof row.tool_call_id === 'string' && row.tool_call_id) {
    return {
      role: 'tool',
      tool_call_id: row.tool_call_id,
      content: String(row.content ?? '').slice(0, 16000),
    };
  }
  if (row.role === 'assistant') {
    const toolCalls = Array.isArray(row.tool_calls)
      ? (row.tool_calls as AgentToolCall[])
      : undefined;
    return {
      role: 'assistant',
      content: String(row.content ?? ''),
      reasoning_content: String(row.reasoning_content ?? ''),
      ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
    };
  }
  return null;
}
