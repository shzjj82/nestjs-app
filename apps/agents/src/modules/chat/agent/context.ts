import type { AgentChatInput } from '@app/common';

/** 当前时间、语言和打开的文章放进本轮用户消息，系统提示词保持不变。 */
export function runtimeContext(input: AgentChatInput, pageTitle?: string): string {
  const zone = safeZone(input.timeZone);
  const now = new Date();
  let stamp = now.toISOString();
  try {
    stamp = new Intl.DateTimeFormat('zh-CN', {
      timeZone: zone,
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(now);
  } catch {
    stamp = now.toISOString();
  }
  const lines = [`当前时间：${stamp}（${zone}）`];
  if (input.locale?.trim()) {
    lines.push(`界面语言：${input.locale.trim().slice(0, 16)}`);
  }
  if (input.pageId) {
    lines.push(
      pageTitle
        ? `用户当前打开的文章：《${pageTitle}》，id=${input.pageId}`
        : `用户当前打开的文章 id=${input.pageId}`,
    );
  }
  return lines.join('\n');
}

function safeZone(value: string | undefined): string {
  const zone = value?.trim() || 'Asia/Shanghai';
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return 'Asia/Shanghai';
  }
}
