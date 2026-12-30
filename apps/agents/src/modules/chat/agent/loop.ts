import { Logger } from '@nestjs/common';
import {
  addModelUsage,
  type AgentChatStreamEvent,
  type AgentRagSource,
  type AgentStepSummary,
  type AgentTurnTrace,
  type ModelUsage,
} from '@app/common';
import {
  streamAgentStep,
  type AgentChatMessage,
  type AgentToolCall,
} from '../../../ai/agent-completions';
import { agentIdleMs, agentMaxSteps } from '../../../ai/env';
import type { RagService } from '../../rag/rag.service';
import { citedSources } from './citations';
import { AGENT_TOOLS, runAgentTool, type AgentToolContext } from './tools';

const REFUSAL = '这次回答没有通过内容审核。请换一种问法。';
const CONTEXT_CHARS = 180_000;

export type AgentLoopResult = {
  reply: string;
  reasoning: string;
  steps: AgentStepSummary[];
  trace: AgentTurnTrace;
  sources: AgentRagSource[];
  usage: ModelUsage | null;
  refused: boolean;
};

export async function* runAgentLoop(input: {
  logger: Logger;
  rag: RagService;
  system: string;
  history: AgentChatMessage[];
  payload: unknown;
  question: string;
  signal: AbortSignal;
}): AsyncGenerator<AgentChatStreamEvent, AgentLoopResult> {
  const messages: AgentChatMessage[] = trimHistory([
    { role: 'system', content: input.system },
    ...input.history,
  ]);
  const ctx: AgentToolContext = {
    payload: input.payload,
    question: input.question,
    sources: [],
    cache: new Map(),
  };
  const steps: AgentStepSummary[] = [];
  const replay: unknown[] = [];
  let reasoningAll = '';
  let usage: ModelUsage | null = null;
  let reply = '';
  const maxSteps = agentMaxSteps();

  for (let step = 0; step < maxSteps; step += 1) {
    throwIfAborted(input.signal);
    const last = step === maxSteps - 1;
    if (last) {
      messages.push({
        role: 'user',
        content: '查找次数已经用完。请只根据已经拿到的资料给出最终回答，不要再调用工具。',
      });
    }
    const idle = idleGuard(input.signal, agentIdleMs());
    let reasoning = '';
    let content = '';
    let toolCalls: AgentToolCall[] = [];
    let finishReason = '';
    try {
      const stream = streamAgentStep(messages, {
        signal: idle.signal,
        tools: [...AGENT_TOOLS],
        toolChoice: last ? 'none' : 'auto',
      });
      while (true) {
        const next = await stream.next();
        if (next.done) {
          reasoning = next.value.reasoning;
          content = next.value.content;
          toolCalls = next.value.toolCalls;
          finishReason = next.value.finishReason;
          usage = addModelUsage(usage, next.value.usage);
          break;
        }
        idle.touch();
        if ('reasoning' in next.value) {
          reasoningAll += next.value.reasoning;
          yield { reasoning: next.value.reasoning };
        } else if (next.value.content) {
          yield { delta: next.value.content };
        }
      }
    } finally {
      idle.stop();
    }

    if (finishReason === 'content_filter') {
      return finish(REFUSAL, '', [], replay, [], usage, true);
    }

    const assistant: AgentChatMessage = {
      role: 'assistant',
      content,
      reasoning_content: reasoning,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
    };
    messages.push(assistant);

    if (!toolCalls.length || last) {
      reply = content.trim();
      break;
    }

    if (content.trim()) {
      yield { progress: content.trim() };
    }
    replay.push(assistant);

    const outcomes = await Promise.all(
      toolCalls.map(async (call) => {
        const id = call.id || `call_${steps.length}`;
        const summary: AgentStepSummary = {
          id,
          tool: call.function.name,
          label: call.function.name,
          status: 'running',
        };
        steps.push(summary);
        const outcome = await runAgentTool(
          { rag: input.rag, logger: input.logger },
          ctx,
          call.function.name,
          call.function.arguments || '{}',
        );
        summary.label = outcome.label.slice(0, 80);
        summary.status = outcome.ok ? 'done' : 'error';
        return { call: { ...call, id }, outcome, summary };
      }),
    );
    for (const item of outcomes) {
      yield { step: { ...item.summary } };
      const toolMessage: AgentChatMessage = {
        role: 'tool',
        tool_call_id: item.call.id,
        content: item.outcome.text.slice(0, 16000),
      };
      messages.push(toolMessage);
      replay.push(toolMessage);
    }
  }

  if (!reply) {
    reply = '这次没有整理出回答。请再问一次，或把问题说得更具体。';
  }
  return finish(reply, reasoningAll, steps, replay, citedSources(reply, ctx.sources), usage, false);
}

function finish(
  reply: string,
  reasoning: string,
  steps: AgentStepSummary[],
  replay: unknown[],
  sources: AgentRagSource[],
  usage: ModelUsage | null,
  refused: boolean,
): AgentLoopResult {
  return {
    reply,
    reasoning,
    steps,
    sources,
    usage,
    refused,
    trace: { reasoning, steps, messages: replay },
  };
}

/** 超出预算时从最早的轮次裁掉，系统提示和最近一轮保留。 */
export function trimHistory(messages: AgentChatMessage[]): AgentChatMessage[] {
  let size = messages.reduce((sum, item) => sum + messageSize(item), 0);
  const out = [...messages];
  while (size > CONTEXT_CHARS && out.length > 3) {
    const index = out.findIndex((item, i) => i > 0 && item.role === 'user');
    if (index < 0 || index >= out.length - 1) {
      break;
    }
    let end = index + 1;
    while (end < out.length && out[end]?.role !== 'user') {
      end += 1;
    }
    const removed = out.splice(index, end - index);
    size -= removed.reduce((sum, item) => sum + messageSize(item), 0);
  }
  return out;
}

function messageSize(message: AgentChatMessage): number {
  return JSON.stringify(message).length;
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function idleGuard(parent: AbortSignal, ms: number) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent.addEventListener('abort', abort);
  let timer = setTimeout(abort, ms);
  return {
    signal: controller.signal,
    touch() {
      clearTimeout(timer);
      timer = setTimeout(abort, ms);
    },
    stop() {
      clearTimeout(timer);
      parent.removeEventListener('abort', abort);
    },
  };
}
