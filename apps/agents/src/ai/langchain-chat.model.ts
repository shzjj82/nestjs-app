import { Injectable, Logger } from '@nestjs/common';
import { ChatDeepSeek } from '@langchain/deepseek';
import { RpcException } from '@nestjs/microservices';
import { addModelUsage, readModelUsage, rpcFail, type ModelUsage } from '@app/common';
import { aiApiBase, aiApiKey, aiModel } from './env';
import type { UpstreamMessage } from '../modules/chat/history';
import type { ChatToolSpec } from '../modules/chat/tool-choice';
import { appendWebCitations, citationsFromPayload } from './citations';
import type {
  ChatCompleteOptions,
  ChatCompleteResult,
  ChatModelPort,
  ChatToolCallResult,
} from './chat-model.port';

const WEB_TOOLS = [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }];

@Injectable()
export class LangChainChatModel implements ChatModelPort {
  private readonly logger = new Logger('AgentsLangChain');

  async complete(
    messages: UpstreamMessage[],
    options: ChatCompleteOptions,
  ): Promise<ChatCompleteResult> {
    const payload = (await this.client().completionWithRetry(
      this.request(messages, options, false) as never,
      { signal: options.signal },
    )) as unknown as Record<string, unknown>;
    this.assertPayload(payload);
    const choice = firstChoice(payload);
    const message = asRecord(choice?.message);
    const text = contentText(message.content);
    const citations = citationsFromPayload({
      annotations: message.annotations,
      server_tool_calls: message.server_tool_calls,
    });
    return {
      text: appendWebCitations(text, citations),
      usage: readModelUsage(payload),
    };
  }

  async *stream(
    messages: UpstreamMessage[],
    options: ChatCompleteOptions,
    spent: { usage: ModelUsage | null },
  ): AsyncGenerator<string> {
    const stream = (await this.client().completionWithRetry(
      this.request(messages, options, true) as never,
      { signal: options.signal },
    )) as unknown as AsyncIterable<Record<string, unknown>>;
    let citations = citationsFromPayload(null);
    let requestUsage: ModelUsage | null = null;
    let collected = '';
    for await (const chunk of stream) {
      this.assertPayload(chunk);
      const usage = readModelUsage(chunk);
      if (usage) {
        requestUsage = usage;
      }
      const choice = firstChoice(chunk);
      const delta = asRecord(choice?.delta);
      const nextCitations = citationsFromPayload({
        annotations: delta.annotations ?? choice?.annotations,
        server_tool_calls: delta.server_tool_calls ?? choice?.server_tool_calls,
      });
      if (nextCitations.length) {
        citations = nextCitations;
      }
      const text = contentText(delta.content);
      if (text) {
        collected += text;
        yield text;
      }
    }
    spent.usage = addModelUsage(spent.usage, requestUsage);
    const withCitations = appendWebCitations(collected, citations);
    if (withCitations.length > collected.length) {
      yield withCitations.slice(collected.length);
    }
  }

  async chooseTools(
    query: string,
    system: string,
    tools: ChatToolSpec[],
    signal: AbortSignal,
  ): Promise<ChatToolCallResult> {
    const payload = (await this.client().completionWithRetry(
      {
        model: aiModel(),
        temperature: 0,
        max_tokens: 256,
        tool_choice: 'auto',
        thinking: { type: 'disabled' },
        tools: tools.map((spec) => ({
          type: 'function',
          function: {
            name: spec.name,
            description: spec.description,
            parameters: spec.parameters,
          },
        })),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: query.slice(0, 2000) },
        ],
      } as never,
      { signal },
    )) as unknown as Record<string, unknown>;
    const message = asRecord(firstChoice(payload)?.message);
    return {
      toolCalls: message.tool_calls,
      usage: readModelUsage(payload),
    };
  }

  private client(): ChatDeepSeek {
    const apiKey = aiApiKey();
    if (!apiKey) {
      rpcFail(503, 'AI_NOT_CONFIGURED');
    }
    return new ChatDeepSeek({
      apiKey,
      model: aiModel(),
      configuration: { baseURL: aiApiBase() },
    });
  }

  private request(
    messages: UpstreamMessage[],
    options: ChatCompleteOptions,
    stream: boolean,
  ): Record<string, unknown> {
    return {
      model: options.model?.trim() || aiModel(),
      temperature: options.temperature ?? 0.7,
      messages,
      stream,
      thinking: { type: 'disabled' },
      safety_check: { level: 'high' },
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(options.web ? { tools: WEB_TOOLS } : {}),
    };
  }

  private assertPayload(payload: Record<string, unknown>) {
    const error = payload.error;
    if (!error) {
      return;
    }
    const detail =
      typeof error === 'object' && error && 'message' in error
        ? String((error as { message: unknown }).message)
        : String(error);
    this.logger.error(`AI upstream error ${detail.slice(0, 500)}`);
    rpcFail(502, 'AI_UPSTREAM_502');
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
  const status = statusOf(err);
  if (status) {
    messages.push(`AI_UPSTREAM_${status}`);
  }
  return messages.some((item) => item.includes('AI_UPSTREAM_'));
}

export function mapModelError(logger: Logger, err: unknown): never {
  if (err instanceof RpcException) {
    throw err;
  }
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    throw err;
  }
  const status = statusOf(err) ?? 502;
  const detail = err instanceof Error ? err.message : String(err);
  logger.error(`AI upstream error ${status} ${detail.slice(0, 500)}`);
  rpcFail(502, `AI_UPSTREAM_${status}`);
}

function statusOf(err: unknown): number | null {
  if (!err || typeof err !== 'object') {
    return null;
  }
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 ? status : null;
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

function contentText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (part && typeof part === 'object' && 'text' in part) {
        return String((part as { text?: unknown }).text ?? '');
      }
      return '';
    })
    .join('');
}
