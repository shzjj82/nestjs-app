import type { AgentChatAttachment } from '@app/common';

const CHAT_IMAGE_MAX = 6;

export type UnderstoodAttachments = {
  visionUrls: string[];
  appendix: string;
};

export function publicImageUrl(url: string): string {
  const value = url.trim();
  return /^https?:\/\//i.test(value) ? value : '';
}

/** 聊天图片直接交给 Flash 看图；文本附件仍写入附录。 */
export async function understandAttachments(
  attachments: AgentChatAttachment[],
): Promise<UnderstoodAttachments> {
  const images = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'image' }> => item.kind === 'image')
    .slice(0, CHAT_IMAGE_MAX);
  const texts = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'text' }> => item.kind === 'text')
    .map((item) => `【附件文本：${item.name}】\n${item.text.slice(0, 12000)}`);

  const visionUrls = images.map((item) => publicImageUrl(item.url)).filter(Boolean);
  const imageNotes = images.map((item) => `【图片：${item.name}】`);

  return {
    visionUrls,
    appendix: [...imageNotes, ...texts].filter(Boolean).join('\n\n'),
  };
}
