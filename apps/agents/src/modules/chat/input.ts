import type {
  AgentChatAttachment,
  AgentChatInput,
  AgentClientToolResult,
  AgentClientToolSpec,
  AgentReasoningEffort,
} from '@app/common';
import { asRecord, optionalString, rpcFail } from '@app/common';
import { SERVER_TOOL_NAMES } from './agent/tools';
import { normalizeMessages } from './messages';

const MAX_CLIENT_TOOLS = 32;
const MAX_TOOL_SCHEMA_CHARS = 16_000;
const TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function parseChatInput(payload: unknown): AgentChatInput {
  const data = asRecord(payload);
  const deep = data.mode === 'deep';
  const conversationId = optionalString(data.conversationId);
  const clientTools = deep ? parseClientTools(data.clientTools) : [];
  const toolResults = deep ? parseToolResults(data.toolResults) : [];
  const resuming = deep && toolResults.length > 0;

  if (resuming && !conversationId) {
    rpcFail(400, '续跑工具结果需要 conversationId');
  }

  let messages: AgentChatInput['messages'] = [];
  if (!resuming) {
    if (!Array.isArray(data.messages)) {
      rpcFail(400, 'AI_EMPTY');
    }
    messages = normalizeMessages(data.messages, deep ? 30000 : 8000);
    if (messages.length === 0 || messages[messages.length - 1]?.role !== 'user') {
      rpcFail(400, 'AI_EMPTY');
    }
  } else if (Array.isArray(data.messages)) {
    messages = normalizeMessages(data.messages, 30000);
  }

  const ragTopK = Number(data.ragTopK);
  const reasoningEffort = deep ? parseReasoningEffort(data.reasoningEffort) : undefined;
  return {
    messages,
    attachments: resuming ? [] : parseAttachments(data.attachments, deep),
    system: optionalString(data.system),
    conversationId,
    sync: data.sync !== false,
    rag: data.rag === true,
    ragTopK:
      Number.isFinite(ragTopK) && ragTopK > 0
        ? Math.min(20, Math.floor(ragTopK))
        : undefined,
    ...(deep ? { mode: 'deep' as const } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    pageId: uuidOrUndefined(data.pageId),
    timeZone: optionalString(data.timeZone)?.slice(0, 64),
    locale: optionalString(data.locale)?.slice(0, 16),
    regenerate: !resuming && data.regenerate === true,
    ...(clientTools.length ? { clientTools } : {}),
    ...(toolResults.length ? { toolResults } : {}),
  };
}

function parseClientTools(raw: unknown): AgentClientToolSpec[] {
  if (raw == null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    rpcFail(400, 'clientTools 必须是数组');
  }
  const seen = new Set<string>();
  const out: AgentClientToolSpec[] = [];
  for (const item of raw) {
    if (out.length >= MAX_CLIENT_TOOLS) {
      break;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!name || !TOOL_NAME_RE.test(name) || SERVER_TOOL_NAMES.has(name) || seen.has(name)) {
      continue;
    }
    const description =
      typeof rec.description === 'string' ? rec.description.trim().slice(0, 1000) : '';
    const params =
      rec.parameters && typeof rec.parameters === 'object' && !Array.isArray(rec.parameters)
        ? { type: 'object', ...(rec.parameters as Record<string, unknown>) }
        : { type: 'object', properties: {} };
    let serialized = '';
    try {
      serialized = JSON.stringify(params);
    } catch {
      continue;
    }
    if (serialized.length > MAX_TOOL_SCHEMA_CHARS) {
      continue;
    }
    seen.add(name);
    out.push({ name, description, parameters: params });
  }
  return out;
}

function parseToolResults(raw: unknown): AgentClientToolResult[] {
  if (raw == null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    rpcFail(400, 'toolResults 必须是数组');
  }
  const out: AgentClientToolResult[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CLIENT_TOOLS) {
      break;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 128) : '';
    if (!id || seen.has(id)) {
      continue;
    }
    const statusRaw = typeof rec.status === 'string' ? rec.status.trim() : '';
    const status: AgentClientToolResult['status'] =
      statusRaw === 'done' || statusRaw === 'error' || statusRaw === 'denied'
        ? statusRaw
        : 'error';
    const content = typeof rec.content === 'string' ? rec.content.slice(0, 16_000) : '';
    const label = optionalString(rec.label)?.slice(0, 120);
    const pageId = uuidOrUndefined(rec.pageId);
    seen.add(id);
    out.push({
      id,
      content,
      status,
      ...(label ? { label } : {}),
      ...(pageId ? { pageId } : {}),
    });
  }
  return out;
}

function uuidOrUndefined(value: unknown): string | undefined {
  const text = optionalString(value);
  return text && /^[0-9a-f-]{36}$/i.test(text) ? text : undefined;
}

function parseReasoningEffort(value: unknown): AgentReasoningEffort | undefined {
  const raw = optionalString(value)?.toLowerCase();
  if (!raw) {
    return undefined;
  }
  if (raw === 'low' || raw === 'minimal') {
    return 'low';
  }
  if (raw === 'high' || raw === 'medium') {
    return 'high';
  }
  if (raw === 'max' || raw === 'xhigh' || raw === 'ultra') {
    return 'max';
  }
  return undefined;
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
