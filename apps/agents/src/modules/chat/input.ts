import type { AgentChatAttachment, AgentChatInput } from '@app/common';
import { asRecord, optionalString, rpcFail } from '@app/common';
import { normalizeMessages } from './messages';

export function parseChatInput(payload: unknown): AgentChatInput {
  const data = asRecord(payload);
  if (!Array.isArray(data.messages)) {
    rpcFail(400, 'AI_EMPTY');
  }
  const deep = data.mode === 'deep';
  const messages = normalizeMessages(data.messages, deep ? 30000 : 8000);
  if (messages.length === 0 || messages[messages.length - 1]?.role !== 'user') {
    rpcFail(400, 'AI_EMPTY');
  }
  const ragTopK = Number(data.ragTopK);
  const conversationId = optionalString(data.conversationId);
  return {
    messages,
    attachments: parseAttachments(data.attachments, deep),
    system: optionalString(data.system),
    conversationId,
    sync: data.sync !== false,
    rag: data.rag === true,
    ragTopK:
      Number.isFinite(ragTopK) && ragTopK > 0
        ? Math.min(20, Math.floor(ragTopK))
        : undefined,
    ...(deep ? { mode: 'deep' as const } : {}),
    pageId: uuidOrUndefined(data.pageId),
    timeZone: optionalString(data.timeZone)?.slice(0, 64),
    locale: optionalString(data.locale)?.slice(0, 16),
    regenerate: data.regenerate === true,
  };
}

function uuidOrUndefined(value: unknown): string | undefined {
  const text = optionalString(value);
  return text && /^[0-9a-f-]{36}$/i.test(text) ? text : undefined;
}

function parseAttachments(raw: unknown, deep = false): AgentChatAttachment[] {
  if (raw == null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    rpcFail(400, 'attachments 必须是数组');
  }
  const items: AgentChatAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (rec.kind === 'image') {
      const name = String(rec.name ?? '').trim();
      const url = String(rec.url ?? '').trim();
      if (!name || !url) {
        continue;
      }
      if (!/^https?:\/\//i.test(url) || url.length > 2000) {
        rpcFail(400, '图片附件须先上传为文件地址');
      }
      items.push({ kind: 'image', name, url });
      continue;
    }
    if (rec.kind === 'text') {
      const name = String(rec.name ?? '').trim();
      const text = String(rec.text ?? '').slice(0, deep ? 50000 : 12000);
      const url = String(rec.url ?? '').trim();
      if (name && text) {
        items.push({
          kind: 'text',
          name,
          text,
          ...(/^https?:\/\//i.test(url) && url.length <= 2000 ? { url } : {}),
        });
      }
    }
  }
  return items;
}
