import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ModelUsage } from '@app/common';
import { CHAT_MODEL, type ChatModelPort } from '../../ai/chat-model.port';
import { aiApiKey } from '../../ai/env';

export const LOOKUP_MATERIAL = 'lookup_material';
export const LIST_TODOS = 'list_todos';

export type ChatToolName = typeof LOOKUP_MATERIAL | typeof LIST_TODOS;

export type ChosenTool = {
  name: ChatToolName;
  query: string;
};

export type ChatToolSpec = {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: { query: { type: 'string'; description: string } };
    required: ['query'];
  };
};

const CHOICE_TIMEOUT_MS = 12_000;

const CHOICE_SYSTEM = `你只决定要调用哪些工具，不要回答用户。
lookup_material：用户在问概念、事实、流程、文档内容，或只给出一个主题名。
list_todos：用户在问自己的任务、安排或完成情况。
两件事都问到时，两个工具都调用。
只问自己的任务时，不要调用 lookup_material。
只问文档里怎么写待办时，不要调用 list_todos。
打招呼、改写、润色时不要调用任何工具。`;

const LOCAL_CHAT_TOOLS: ChatToolSpec[] = [
  {
    name: LOOKUP_MATERIAL,
    description:
      '查知识库。用户在问概念、事实、流程、文档内容，或只给出一个主题名时调用。可以和 list_todos 一起调用。只问自己的任务时不要调用。打招呼、改写、润色不要调用。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '用来检索的原话或更短的主题' },
      },
      required: ['query'],
    },
  },
  {
    name: LIST_TODOS,
    description:
      '读取当前用户自己的待办。用户在问自己的任务、安排或完成情况时调用。可以和 lookup_material 一起调用。只问文档里怎么写待办时不要调用。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '用户原话' },
      },
      required: ['query'],
    },
  },
];

const KNOWN_TOOLS = new Set<string>(LOCAL_CHAT_TOOLS.map((tool) => tool.name));

/** 本地工具在前。以后把 MCP listTools 转成同样的形状后传进来。 */
export function chatToolSpecs(extra: ChatToolSpec[] = []): ChatToolSpec[] {
  return [...LOCAL_CHAT_TOOLS, ...extra];
}

export function chosenToolsFromMessage(message: unknown, fallbackQuery: string): ChosenTool[] {
  if (!message || typeof message !== 'object') {
    return [];
  }
  const calls = (message as { tool_calls?: unknown }).tool_calls;
  if (!Array.isArray(calls)) {
    return [];
  }
  const fallback = fallbackQuery.trim().slice(0, 2000);
  const picked: ChosenTool[] = [];
  const seen = new Set<string>();
  for (const call of calls) {
    if (!call || typeof call !== 'object') {
      return [];
    }
    const fn = (call as { function?: unknown }).function;
    const named = call as { name?: unknown; args?: unknown };
    const name =
      fn && typeof fn === 'object'
        ? (fn as { name?: unknown }).name
        : named.name;
    const rawArgs =
      fn && typeof fn === 'object'
        ? (fn as { arguments?: unknown }).arguments
        : named.args;
    if (typeof name !== 'string' || !KNOWN_TOOLS.has(name) || seen.has(name)) {
      continue;
    }
    let query = fallback;
    if (typeof rawArgs === 'string' && rawArgs.trim()) {
      try {
        const parsed = JSON.parse(rawArgs) as { query?: unknown };
        if (typeof parsed.query === 'string' && parsed.query.trim()) {
          query = parsed.query.trim().slice(0, 2000);
        }
      } catch {
        return [];
      }
    } else if (rawArgs && typeof rawArgs === 'object' && 'query' in rawArgs) {
      const value = (rawArgs as { query?: unknown }).query;
      if (typeof value === 'string' && value.trim()) {
        query = value.trim().slice(0, 2000);
      }
    }
    seen.add(name);
    picked.push({ name: name as ChatToolName, query });
  }
  return picked;
}

export function chosenToolsFromCompletion(payload: unknown, fallbackQuery: string): ChosenTool[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || !choices.length || !choices[0] || typeof choices[0] !== 'object') {
    return [];
  }
  return chosenToolsFromMessage(
    (choices[0] as { message?: unknown }).message,
    fallbackQuery,
  );
}

@Injectable()
export class ChatToolChooser {
  private readonly logger = new Logger('AgentsTools');

  constructor(@Inject(CHAT_MODEL) private readonly model: ChatModelPort) {}

  async choose(query: string): Promise<{ tools: ChosenTool[]; usage: ModelUsage | null }> {
    const text = query.trim();
    const apiKey = aiApiKey();
    if (!text || !apiKey) {
      return { tools: [], usage: null };
    }
    try {
      const chosen = await this.model.chooseTools(
        text,
        CHOICE_SYSTEM,
        chatToolSpecs(),
        AbortSignal.timeout(CHOICE_TIMEOUT_MS),
      );
      return {
        tools: chosenToolsFromMessage({ tool_calls: chosen.toolCalls }, text),
        usage: chosen.usage,
      };
    } catch (err) {
      this.logger.warn(
        `tool choice failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { tools: [], usage: null };
    }
  }
}
