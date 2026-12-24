import { Logger } from '@nestjs/common';
import { addModelUsage, type ModelUsage } from '@app/common';
import type { ChatModelPort } from '../../ai/chat-model.port';
import { isUpstreamError, mapModelError } from '../../ai/langchain-chat.model';
import type { UpstreamMessage } from './history';

export { isUpstreamError };

export async function callModel(
  client: ChatModelPort,
  logger: Logger,
  messages: UpstreamMessage[],
  signal: AbortSignal,
  web: boolean,
): Promise<{ text: string; usage: ModelUsage | null }> {
  try {
    const result = await client.complete(messages, { signal, web });
    return { text: result.text.trim(), usage: result.usage };
  } catch (err) {
    mapModelError(logger, err);
  }
}

export async function* iterateUpstream(
  client: ChatModelPort,
  logger: Logger,
  messages: UpstreamMessage[],
  signal: AbortSignal,
  spent: { usage: ModelUsage | null },
  web: boolean,
): AsyncGenerator<string> {
  try {
    for await (const delta of client.stream(messages, { signal, web }, spent)) {
      if (delta) {
        yield delta;
      }
    }
  } catch (err) {
    mapModelError(logger, err);
  }
}

export function mergeUsage(
  left: ModelUsage | null,
  right: ModelUsage | null,
): ModelUsage | null {
  return addModelUsage(left, right);
}
