import { Logger } from '@nestjs/common';
import {
  addModelUsage,
  type AgentChatStreamEvent,
  type AgentClientToolCall,
  type AgentClientToolSpec,
  type AgentRagSource,
  type AgentReasoningEffort,
  type AgentStepSummary,
  type AgentTimelineItem,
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
import {
  AGENT_TOOLS,
  runAgentTool,
  toolRunningInfo,
  type AgentToolContext,
} from './tools';

const REFUSAL = '这次回答没有通过内容审核。请换一种问法。';
const CONTEXT_CHARS = 180_000;

export type AgentLoopResume = {
  usedSteps: number;
  timeline: AgentTimelineItem[];
  steps: AgentStepSummary[];
  reasoning: string;
  replay: unknown[];
  sources: AgentRagSource[];
  durationMs: number;
};

export type AgentLoopResult = {
  reply: string;
  reasoning: string;
  steps: AgentStepSummary[];
  timeline: AgentTimelineItem[];
  durationMs: number;
  trace: AgentTurnTrace;
  sources: AgentRagSource[];
  usage: ModelUsage | null;
  refused: boolean;
  pendingCalls: AgentClientToolCall[];
  usedSteps: number;
};

export async function* runAgentLoop(input: {
  logger: Logger;
  rag: RagService;
  system: string;
  history: AgentChatMessage[];
  payload: unknown;
  question: string;
  signal: AbortSignal;
  clientTools?: AgentClientToolSpec[];
  reasoningEffort?: AgentReasoningEffort;
  resume?: AgentLoopResume;
}): AsyncGenerator<AgentChatStreamEvent, AgentLoopResult> {
  const startedAt = Date.now();
  const baseDurationMs = input.resume?.durationMs ?? 0;
  const elapsedMs = () => Math.max(0, baseDurationMs + (Date.now() - startedAt));

  const messages: AgentChatMessage[] = trimHistory([
    { role: 'system', content: input.system },
    ...input.history,
  ]);
  const ctx: AgentToolContext = {
    payload: input.payload,
    question: input.question,
    sources: [...(input.resume?.sources ?? [])],
    cache: new Map(),
  };

  const steps: AgentStepSummary[] = [...(input.resume?.steps ?? [])];
  const timeline: AgentTimelineItem[] = [...(input.resume?.timeline ?? [])];
  const replay: unknown[] = [...(input.resume?.replay ?? [])];
  let reasoningAll = input.resume?.reasoning ?? '';
  let finalReasoning = '';
  let usage: ModelUsage | null = null;
  let reply = '';

  const clientSpecs = input.clientTools ?? [];
  const clientToolNames = new Set(clientSpecs.map((item) => item.name));
  const allTools = [
    ...AGENT_TOOLS,
    ...clientSpecs.map((spec) => ({
      type: 'function',
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    })),
  ];

  const maxSteps = agentMaxSteps();
  const startStep = input.resume?.usedSteps ?? 0;
  const endStep = Math.max(maxSteps, startStep + 1);
  let usedSteps = startStep;

  for (let step = startStep; step < endStep; step += 1) {
    throwIfAborted(input.signal);
    const last = step >= maxSteps - 1;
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
        tools: allTools,
        toolChoice: last ? 'none' : 'auto',
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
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

    usedSteps = step + 1;

    if (finishReason === 'content_filter') {
      return finish({
        reply: REFUSAL,
        reasoning: '',
        finalReasoning: '',
        steps: [],
        timeline: [],
        durationMs: elapsedMs(),
        replay,
        sources: [],
        usage,
        refused: true,
        pendingCalls: [],
        usedSteps,
      });
    }

    if (reasoning.trim()) {
      appendTimelineReasoning(timeline, reasoning);
    }

    // 在进入 messages/replay 前统一规范化 tool_call_id，避免 assistant 与 tool 消息 id 不一致
    const normalizedCalls: AgentToolCall[] = toolCalls.map((call, index) => ({
      ...call,
      id: call.id?.trim() || `call_${step}_${index}`,
    }));

    const assistant: AgentChatMessage = {
      role: 'assistant',
      content,
      reasoning_content: reasoning,
      ...(normalizedCalls.length && !last ? { tool_calls: normalizedCalls } : {}),
    };
    messages.push(assistant);

    if (!normalizedCalls.length || last) {
      reply = content.trim();
      finalReasoning = reasoning;
      break;
    }

    if (content.trim()) {
      const note = content.trim();
      yield { progress: note };
      appendTimelineNote(timeline, note);
    }
    replay.push(assistant);

    const serverCalls = normalizedCalls.filter(
      (call) => !clientToolNames.has(call.function.name),
    );
    const clientCalls = normalizedCalls.filter((call) =>
      clientToolNames.has(call.function.name),
    );

    if (serverCalls.length) {
      const prepared = serverCalls.map((call) => {
        const info = toolRunningInfo(call.function.name, call.function.arguments || '{}');
        const summary: AgentStepSummary = {
          id: call.id,
          tool: call.function.name,
          label: info.label.slice(0, 80),
          status: 'running',
          ...(info.pageId ? { pageId: info.pageId } : {}),
        };
        upsertStep(steps, summary);
        upsertTimelineStep(timeline, summary);
        return { call, summary };
      });
      for (const item of prepared) {
        yield { step: { ...item.summary } };
      }

      const outcomes = await Promise.all(
        prepared.map(async ({ call, summary }) => {
          const outcome = await runAgentTool(
            { rag: input.rag, logger: input.logger },
            ctx,
            call.function.name,
            call.function.arguments || '{}',
          );
          const doneSummary: AgentStepSummary = {
            ...summary,
            label: outcome.label.slice(0, 80),
            status: outcome.ok ? 'done' : 'error',
            ...(outcome.pageId ? { pageId: outcome.pageId } : {}),
          };
          return { call, outcome, summary: doneSummary };
        }),
      );

      for (const item of outcomes) {
        upsertStep(steps, item.summary);
        upsertTimelineStep(timeline, item.summary);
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

    if (clientCalls.length) {
      const pendingCalls: AgentClientToolCall[] = clientCalls.map((call) => ({
        id: call.id,
        name: call.function.name,
        arguments: parseToolArguments(call.function.arguments),
      }));
      const durationMs = elapsedMs();
      return finish({
        reply: '',
        reasoning: reasoningAll,
        finalReasoning: '',
        steps,
        timeline,
        durationMs,
        replay,
        sources: ctx.sources,
        usage,
        refused: false,
        pendingCalls,
        usedSteps,
      });
    }
  }

  if (!reply) {
    reply = '这次没有整理出回答。请再问一次，或把问题说得更具体。';
  }
  return finish({
    reply,
    reasoning: reasoningAll,
    finalReasoning,
    steps,
    timeline,
    durationMs: elapsedMs(),
    replay,
    sources: citedSources(reply, ctx.sources),
    usage,
    refused: false,
    pendingCalls: [],
    usedSteps,
  });
}

function finish(input: {
  reply: string;
  reasoning: string;
  finalReasoning: string;
  steps: AgentStepSummary[];
  timeline: AgentTimelineItem[];
  durationMs: number;
  replay: unknown[];
  sources: AgentRagSource[];
  usage: ModelUsage | null;
  refused: boolean;
  pendingCalls: AgentClientToolCall[];
  usedSteps: number;
}): AgentLoopResult {
  const paused = input.pendingCalls.length > 0;
  return {
    reply: input.reply,
    reasoning: input.reasoning,
    steps: input.steps,
    timeline: input.timeline,
    durationMs: input.durationMs,
    sources: input.sources,
    usage: input.usage,
    refused: input.refused,
    pendingCalls: input.pendingCalls,
    usedSteps: input.usedSteps,
    trace: {
      reasoning: input.reasoning,
      ...(input.finalReasoning ? { finalReasoning: input.finalReasoning } : {}),
      steps: input.steps,
      messages: input.replay,
      timeline: input.timeline,
      durationMs: input.durationMs,
      ...(paused
        ? {
            sources: input.sources,
            pending: {
              calls: input.pendingCalls,
              usedSteps: input.usedSteps,
              durationMs: input.durationMs,
            },
          }
        : { pending: null }),
    },
  };
}

export function appendTimelineReasoning(
  timeline: AgentTimelineItem[],
  text: string,
): void {
  if (!text) {
    return;
  }
  const last = timeline[timeline.length - 1];
  if (last && last.kind === 'reasoning') {
    last.text += text;
    return;
  }
  timeline.push({ kind: 'reasoning', text });
}

export function appendTimelineNote(
  timeline: AgentTimelineItem[],
  text: string,
): void {
  const trimmed = text.trim();
  if (!trimmed) {
    return;
  }
  timeline.push({ kind: 'note', text: trimmed });
}

export function upsertStep(
  steps: AgentStepSummary[],
  step: AgentStepSummary,
): void {
  const index = steps.findIndex((item) => item.id === step.id);
  if (index < 0) {
    steps.push({ ...step });
    return;
  }
  steps[index] = { ...step };
}

export function upsertTimelineStep(
  timeline: AgentTimelineItem[],
  step: AgentStepSummary,
): void {
  const index = timeline.findIndex(
    (item) => item.kind === 'step' && item.step.id === step.id,
  );
  if (index < 0) {
    timeline.push({ kind: 'step', step: { ...step } });
    return;
  }
  timeline[index] = { kind: 'step', step: { ...step } };
}

function parseToolArguments(raw: string): Record<string, unknown> {
  if (!raw?.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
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
