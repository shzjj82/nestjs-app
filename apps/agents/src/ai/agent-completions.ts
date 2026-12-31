import { readModelUsage, type AgentReasoningEffort, type ModelUsage } from '@app/common';
import { agentReasoningEffort, aiApiBase, aiApiKey, aiModel } from './env';

export type AgentToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type AgentChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Array<Record<string, unknown>> }
  | {
      role: 'assistant';
      content: string;
      reasoning_content: string;
      tool_calls?: AgentToolCall[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export type AgentStepResult = {
  reasoning: string;
  content: string;
  toolCalls: AgentToolCall[];
  finishReason: string;
  usage: ModelUsage | null;
};

export type AgentStepDelta =
  | { reasoning: string }
  | { content: string };

/**
 * 深度问答的单步流式调用。
 * 用原生 fetch，避免 LangChain 丢掉 reasoning_content 和 tool_calls。
 * 思考模式不传 temperature。带 tools 时每条助手消息都回传 reasoning_content。
 */
export async function* streamAgentStep(
  messages: AgentChatMessage[],
  options: {
    signal: AbortSignal;
    tools: unknown[];
    toolChoice: 'auto' | 'none';
    reasoningEffort?: AgentReasoningEffort;
  },
): AsyncGenerator<AgentStepDelta, AgentStepResult> {
  const apiKey = aiApiKey();
  if (!apiKey) {
    throw Object.assign(new Error('AI_NOT_CONFIGURED'), { status: 503 });
  }
  const response = await fetch(`${chatCompletionsUrl()}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: aiModel(),
      messages,
      stream: true,
      stream_options: { include_usage: true },
      thinking: { type: 'enabled' },
      reasoning_effort: options.reasoningEffort ?? agentReasoningEffort(),
      safety_check: { level: 'high' },
      tools: options.tools,
      tool_choice: options.toolChoice,
    }),
    signal: options.signal,
  });
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    throw Object.assign(new Error(detail.slice(0, 300) || `AI_UPSTREAM_${response.status}`), {
      status: response.status,
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let reasoning = '';
  let content = '';
  let finishReason = '';
  let usage: ModelUsage | null = null;
  const calls = new Map<number, AgentToolCall>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop() ?? '';
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        continue;
      }
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') {
        continue;
      }
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(data) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (chunk.error) {
        const message =
          typeof chunk.error === 'object' && chunk.error && 'message' in chunk.error
            ? String((chunk.error as { message: unknown }).message)
            : String(chunk.error);
        throw Object.assign(new Error(message.slice(0, 300)), { status: 502 });
      }
      const nextUsage = readModelUsage(chunk);
      if (nextUsage) {
        usage = nextUsage;
      }
      const choice = firstChoice(chunk);
      if (!choice) {
        continue;
      }
      if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
      const delta = asRecord(choice.delta);
      const reasoningDelta = textOf(delta.reasoning_content);
      if (reasoningDelta) {
        reasoning += reasoningDelta;
        yield { reasoning: reasoningDelta };
      }
      const contentDelta = textOf(delta.content);
      if (contentDelta) {
        content += contentDelta;
        yield { content: contentDelta };
      }
      mergeToolCalls(calls, delta.tool_calls);
    }
  }

  return {
    reasoning,
    content,
    toolCalls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map((item) => item[1]),
    finishReason,
    usage,
  };
}

function chatCompletionsUrl(): string {
  const base = aiApiBase();
  return base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/chat/completions`;
}

function firstChoice(payload: Record<string, unknown>): Record<string, unknown> | null {
  const choices = payload.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== 'object') {
    return null;
  }
  return choices[0] as Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function mergeToolCalls(calls: Map<number, AgentToolCall>, raw: unknown) {
  if (!Array.isArray(raw)) {
    return;
  }
  for (const item of raw) {
    const row = asRecord(item);
    const index = Number(row.index);
    if (!Number.isInteger(index) || index < 0) {
      continue;
    }
    const current = calls.get(index) ?? {
      id: '',
      type: 'function' as const,
      function: { name: '', arguments: '' },
    };
    if (typeof row.id === 'string' && row.id) {
      current.id = row.id;
    }
    const fn = asRecord(row.function);
    if (typeof fn.name === 'string' && fn.name) {
      current.function.name += fn.name;
    }
    if (typeof fn.arguments === 'string') {
      current.function.arguments += fn.arguments;
    }
    calls.set(index, current);
  }
}
