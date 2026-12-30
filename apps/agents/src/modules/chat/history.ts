import type { AgentChatAttachment, AgentChatRole } from '@app/common';

export type ChatContent =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type UpstreamMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContent[];
};

export type NormalizedMessage = { role: AgentChatRole; content: string };

export const CHAT_HISTORY_LIMIT = 24;

export function normalizeMessages(messages: unknown[], charLimit = 8000): NormalizedMessage[] {
  return sanitizeChatHistory(
    messages
      .filter(
        (item): item is { role: AgentChatRole; content: unknown } =>
          Boolean(item) &&
          typeof item === 'object' &&
          ((item as { role?: unknown }).role === 'user' ||
            (item as { role?: unknown }).role === 'assistant'),
      )
      .map((item) => ({
        role: item.role,
        content: String(item.content ?? ''),
      })),
    CHAT_HISTORY_LIMIT,
    charLimit,
  );
}

export function sanitizeChatHistory(
  messages: NormalizedMessage[],
  limit = CHAT_HISTORY_LIMIT,
  charLimit = 8000,
): NormalizedMessage[] {
  const cleaned: NormalizedMessage[] = [];
  for (const item of messages) {
    const content = item.content.trim().slice(0, charLimit);
    if (!content) {
      continue;
    }
    const last = cleaned[cleaned.length - 1];
    if (last && last.role === item.role) {
      last.content = `${last.content}\n\n${content}`.slice(0, charLimit);
      continue;
    }
    cleaned.push({ role: item.role, content });
  }
  let history = cleaned;
  if (history.length > limit) {
    history = history.slice(-limit);
  }
  while (history.length && history[0]?.role !== 'user') {
    history = history.slice(1);
  }
  return history;
}

export function describeAttachments(attachments: AgentChatAttachment[]): {
  imageUrls: string[];
  textParts: string[];
} {
  const imageUrls = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'image' }> => item.kind === 'image')
    .map((item) => item.url.trim())
    .filter(Boolean);
  const textParts = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'text' }> => item.kind === 'text')
    .map((item) => `【附件文本：${item.name}】\n${item.text.slice(0, 12000)}`);
  return { imageUrls, textParts };
}

export function contextAppendix(attachments: AgentChatAttachment[], imageNotes: string[] = []): string {
  const { imageUrls, textParts } = describeAttachments(attachments);
  const notes = imageNotes.length
    ? imageNotes
    : imageUrls
        .filter((url) => /^https?:\/\//i.test(url))
        .map((url, index) => `【图片 ${index + 1}】${url}`);
  return [notes.join('\n\n'), textParts.length ? textParts.join('\n\n') : '']
    .filter(Boolean)
    .join('\n\n');
}

export function buildHistoryMessages(
  system: string,
  messages: NormalizedMessage[],
  appendix: string,
  imageUrls: string[],
  multimodal: boolean,
): UpstreamMessage[] {
  const history = messages.map((item, index) => {
    const isLastUser = index === messages.length - 1 && item.role === 'user';
    if (!isLastUser) {
      return { role: item.role, content: item.content } satisfies UpstreamMessage;
    }
    const text = appendix ? `${item.content}\n\n——\n${appendix}` : item.content;
    if (multimodal && imageUrls.length) {
      const content: ChatContent[] = [{ type: 'text', text }];
      for (const url of imageUrls.slice(0, 6)) {
        content.push({ type: 'image_url', image_url: { url } });
      }
      return { role: 'user' as const, content };
    }
    return { role: 'user' as const, content: text };
  });
  return [{ role: 'system', content: system }, ...history];
}
