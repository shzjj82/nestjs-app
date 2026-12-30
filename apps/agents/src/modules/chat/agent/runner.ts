import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  linkifyBareCitations,
  MQTT_PATTERNS,
  rpcFail,
  WIKI_CLIENT,
  type AgentChatInput,
  type AgentChatResult,
  type AgentChatStreamEvent,
  type ModelUsage,
} from '@app/common';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { agentEnabled, agentMaxPerAccount, agentTimeoutMs } from '../../../ai/env';
import { PROMPT_CODES } from '../../prompts/codes';
import { PromptsService } from '../../prompts/prompts.service';
import { ConversationsService } from '../../conversations/conversations.service';
import { RagService } from '../../rag/rag.service';
import { runtimeContext } from './context';
import { replayAgentHistory, userMessage } from './history';
import { enterAgentSlot, leaveAgentSlot } from './limit';
import { runAgentLoop, type AgentLoopResult } from './loop';
import { sessionPayload } from './tools';

@Injectable()
export class AgentChatRunner implements OnModuleInit {
  private readonly logger = new Logger('AgentsDeepChat');

  async onModuleInit() {
    await this.wiki.connect();
  }

  constructor(
    private readonly rag: RagService,
    private readonly conversations: ConversationsService,
    private readonly prompts: PromptsService,
    @Inject(WIKI_CLIENT) private readonly wiki: ClientProxy,
  ) {}

  enabled(): boolean {
    return agentEnabled();
  }

  async complete(
    input: AgentChatInput,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<AgentChatResult> {
    let result: AgentChatResult | null = null;
    for await (const event of this.stream(input, payload, signal)) {
      if ('reply' in event) {
        result = {
          reply: event.reply,
          conversationId: event.conversationId,
          ...(event.sources?.length ? { sources: event.sources } : {}),
          ...(event.usage ? { usage: event.usage } : {}),
          usageRecorded: true,
        };
      }
    }
    if (!result) {
      rpcFail(502, 'AI_EMPTY');
    }
    return result;
  }

  async *stream(
    input: AgentChatInput,
    payload: unknown,
    outer?: AbortSignal,
  ): AsyncGenerator<AgentChatStreamEvent> {
    if (!agentEnabled()) {
      rpcFail(503, 'AI_AGENT_DISABLED');
    }
    const actor = this.conversations.requireActor(payload);
    const slot = actor.accountId || actor.userId;
    if (!enterAgentSlot(slot, agentMaxPerAccount())) {
      rpcFail(429, '深度问答进行中，请稍后再试');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), agentTimeoutMs());
    const onOuter = () => controller.abort();
    outer?.addEventListener('abort', onOuter);
    let usage: ModelUsage | null = null;
    let recorded = false;
    let assistantMessageId = '';
    try {
      const conversation = await this.conversations.resolveForChat({
        conversationId: input.conversationId,
        bizCode: actor.bizCode,
        userId: actor.userId,
        accountId: actor.accountId,
      });
      yield { conversationId: conversation.id };

      let skipAssistantId: string | null = null;
      let userContent = '';
      if (input.regenerate && input.conversationId) {
        skipAssistantId = await this.conversations.resetLastAssistant(conversation.id);
      }
      const rows = await this.conversations.loadAgentRows(conversation.id);
      const lastUser = [...rows].reverse().find((row) => row.role === 'user');
      if (!skipAssistantId) {
        const incoming = [...input.messages].reverse().find((item) => item.role === 'user');
        userContent = incoming?.content.trim() ?? '';
        if (!userContent && !input.attachments?.length) {
          rpcFail(400, '请先写一条问题');
        }
        const started = await this.conversations.startTurn({
          conversation,
          userContent: userContent || '（附件）',
          attachments: input.attachments,
        });
        assistantMessageId = started.assistantMessageId;
      } else {
        assistantMessageId = skipAssistantId;
        userContent = lastUser?.content ?? '';
      }

      const history = replayAgentHistory(rows, { skipAssistantId });
      if (!skipAssistantId) {
        const pageTitle = input.pageId ? await this.pageTitle(payload, input.pageId) : '';
        const context = runtimeContext(input, pageTitle);
        const asked = userMessage(userContent, input.attachments ?? []);
        history.push(appendContext(asked, context));
      }

      const system = await this.prompts.text(PROMPT_CODES.chatAgent);
      const loop = runAgentLoop({
        logger: this.logger,
        rag: this.rag,
        system,
        history,
        payload,
        question: userContent,
        signal: controller.signal,
      });
      let finished: AgentLoopResult | null = null;
      while (true) {
        const next = await loop.next();
        if (next.done) {
          finished = next.value;
          break;
        }
        yield next.value;
      }
      if (!finished) {
        rpcFail(502, 'AI_EMPTY');
      }
      usage = finished.usage;
      const reply = linkifyBareCitations(finished.reply.slice(0, 30000));
      await this.conversations.finishAssistant(
        assistantMessageId,
        reply,
        finished.sources,
        finished.refused ? null : finished.trace,
      );
      await this.recordUsage(payload, assistantMessageId, usage);
      recorded = true;
      yield {
        reply,
        conversationId: conversation.id,
        usageRecorded: true,
        ...(finished.sources.length ? { sources: finished.sources } : {}),
        ...(usage ? { usage } : {}),
        ...(finished.steps.length ? { steps: finished.steps } : {}),
        ...(finished.reasoning ? { reasoning: finished.reasoning.slice(0, 4000) } : {}),
      };
    } catch (err) {
      if (!recorded) {
        await this.recordUsage(payload, assistantMessageId, usage);
      }
      if (err instanceof Error && err.name === 'AbortError') {
        rpcFail(504, 'AI_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuter);
      leaveAgentSlot(slot);
    }
  }

  private async pageTitle(payload: unknown, pageId: string): Promise<string> {
    try {
      const raw = await lastValueFrom(
        this.wiki
          .send<{ post?: { title?: string } }>(MQTT_PATTERNS.WIKI_POST_FIND_ID, {
            ...sessionPayload(payload),
            id: pageId,
          })
          .pipe(timeout(4000)),
      );
      return String(raw?.post?.title ?? '');
    } catch {
      return '';
    }
  }

  private async recordUsage(payload: unknown, assistantMessageId: string, usage: ModelUsage | null) {
    if (!usage || !assistantMessageId) {
      return;
    }
    try {
      await lastValueFrom(
        this.wiki
          .send(MQTT_PATTERNS.WIKI_USAGE_RECORD, {
            ...sessionPayload(payload),
            source: 'chat',
            usage,
            dedupeKey: `chat:${assistantMessageId}`.slice(0, 80),
          })
          .pipe(timeout(8000)),
      );
    } catch (err) {
      this.logger.warn(`记录深度问答用量失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function appendContext(
  message: ReturnType<typeof userMessage>,
  context: string,
): ReturnType<typeof userMessage> {
  if (message.role !== 'user') {
    return message;
  }
  if (typeof message.content === 'string') {
    return { role: 'user', content: `${message.content}\n\n${context}` };
  }
  const content = message.content.map((part, index) =>
    index === 0 && part.type === 'text'
      ? { ...part, text: `${String(part.text ?? '')}\n\n${context}` }
      : part,
  );
  return { role: 'user', content };
}
