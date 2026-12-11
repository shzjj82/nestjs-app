import { Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { addModelUsage, readModelUsage, rpcFail, type ModelUsage } from '@app/common';
import { aiApiBase, aiApiKey, aiModel } from '../../ai/env';
import { contentFromUpstreamData, splitSseBlocks } from './upstream';
import type { UpstreamMessage } from './history';

export async function callModel(
  logger: Logger,
  messages: UpstreamMessage[],
  signal: AbortSignal,
  stream: boolean,
): Promise<{ text: string; usage: ModelUsage | null }> {
  const res = await postCompletions(logger, messages, signal, stream);
  if (stream) {
    return { text: '', usage: null };
  }
  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: unknown;
  };
  return {
    text: payload.choices?.[0]?.message?.content?.trim() ?? '',
    usage: readModelUsage(payload),
  };
}

export async function* iterateUpstream(
  logger: Logger,
  messages: UpstreamMessage[],
  signal: AbortSignal,
  spent: { usage: ModelUsage | null },
): AsyncGenerator<string> {
  const res = await postCompletions(logger, messages, signal, true);
  if (!res.body) {
    rpcFail(502, 'AI_EMPTY');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let requestUsage: ModelUsage | null = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const split = splitSseBlocks(buffer);
    buffer = split.rest;
    for (const data of split.events) {
      const usage = readModelUsage(parseJson(data));
      if (usage) requestUsage = usage;
      const delta = contentFromUpstreamData(data);
      if (delta) {
        yield delta;
      }
    }
  }
  spent.usage = addModelUsage(spent.usage, requestUsage);
}

async function postCompletions(
  logger: Logger,
  messages: UpstreamMessage[],
  signal: AbortSignal,
  stream: boolean,
): Promise<Response> {
  const res = await fetch(`${aiApiBase()}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${aiApiKey()}`,
    },
    body: JSON.stringify({
      model: aiModel(),
      temperature: 0.7,
      messages,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    }),
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    logger.error(`AI upstream error ${res.status} ${detail.slice(0, 500)}`);
    rpcFail(502, `AI_UPSTREAM_${res.status}`);
  }
  return res;
}

function parseJson(data: string): unknown {
  if (!data || data === '[DONE]') return null;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return null;
  }
}

export function isUpstreamError(err: unknown): boolean {
  const messages: string[] = [];
  if (err instanceof Error) {
    messages.push(err.message);
  }
  if (err instanceof RpcException) {
    const payload = err.getError();
    if (typeof payload === 'string') {
      messages.push(payload);
    } else if (payload && typeof payload === 'object' && 'message' in payload) {
      messages.push(String((payload as { message: unknown }).message));
    }
  }
  return messages.some((item) => item.includes('AI_UPSTREAM_'));
}
