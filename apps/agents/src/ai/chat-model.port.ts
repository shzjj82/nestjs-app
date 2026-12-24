import type { ModelUsage } from '@app/common';
import type { UpstreamMessage } from '../modules/chat/history';
import type { ChatToolSpec } from '../modules/chat/tool-choice';

export const CHAT_MODEL = 'CHAT_MODEL';

export type ChatCompleteOptions = {
  signal: AbortSignal;
  web?: boolean;
  temperature?: number;
  model?: string;
};

export type ChatCompleteResult = {
  text: string;
  usage: ModelUsage | null;
};

export type ChatToolCallResult = {
  toolCalls: unknown;
  usage: ModelUsage | null;
};

export interface ChatModelPort {
  complete(messages: UpstreamMessage[], options: ChatCompleteOptions): Promise<ChatCompleteResult>;
  stream(
    messages: UpstreamMessage[],
    options: ChatCompleteOptions,
    spent: { usage: ModelUsage | null },
  ): AsyncGenerator<string>;
  chooseTools(
    query: string,
    system: string,
    tools: ChatToolSpec[],
    signal: AbortSignal,
  ): Promise<ChatToolCallResult>;
}
