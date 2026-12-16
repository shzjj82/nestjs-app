import { Logger } from '@nestjs/common';
import type { AgentChatAttachment } from '@app/common';
import { OcrService } from '../ocr/ocr.service';

const CHAT_IMAGE_MAX = 6;

export type UnderstoodAttachments = {
  visionUrls: string[];
  appendix: string;
};

export function publicImageUrl(url: string): string {
  const value = url.trim();
  return /^https?:\/\//i.test(value) ? value : '';
}

/** 识别已上传的图片文件，把文字交给对话模型。 */
export async function understandAttachments(
  ocr: Pick<OcrService, 'textsForChat'>,
  logger: Logger,
  attachments: AgentChatAttachment[],
): Promise<UnderstoodAttachments> {
  const images = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'image' }> => item.kind === 'image')
    .slice(0, CHAT_IMAGE_MAX);
  const texts = attachments
    .filter((item): item is Extract<AgentChatAttachment, { kind: 'text' }> => item.kind === 'text')
    .map((item) => `【附件文本：${item.name}】\n${item.text.slice(0, 12000)}`);

  const jobs = images.map((item) => ({
    name: item.name,
    url: publicImageUrl(item.url),
  }));

  let recognized: string[] = [];
  try {
    recognized = await ocr.textsForChat(jobs.map((item) => ({ url: item.url })));
  } catch (err) {
    logger.warn(`chat attachment ocr failed: ${err instanceof Error ? err.message : String(err)}`);
    recognized = jobs.map(() => '');
  }

  const imageNotes = jobs.map((item, index) => {
    const text = (recognized[index] ?? '').trim();
    if (text) {
      return `【图片：${item.name}】\n${text}`;
    }
    return `【图片：${item.name}】未能识别出文字或画面内容。`;
  });

  return {
    visionUrls: jobs.map((item) => item.url).filter(Boolean),
    appendix: [...imageNotes, ...texts].filter(Boolean).join('\n\n'),
  };
}
