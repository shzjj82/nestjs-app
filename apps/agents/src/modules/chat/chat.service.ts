import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AgentChatInput,
  AgentChatResult,
  AgentChatStreamEvent,
  AgentRagSource,
} from '@app/common';
import { addModelUsage, asRecord, linkifyBareCitations, rpcFail, type ModelUsage } from '@app/common';
import type { ConversationEntity } from '../conversations/entity/conversation.entity';
import { RagPort } from '../rag/rag-port';
import { CHAT_MODEL, type ChatModelPort } from '../../ai/chat-model.port';
import { aiConfigured, aiModel, aiTimeoutMs } from '../../ai/env';
import { parseChatInput } from './input';
import { PromptsService } from '../prompts/prompts.service';
import { ChatToolChooser } from './tool-choice';
import { sanitizeChatHistory, type NormalizedMessage } from './messages';
import { prepareTurn } from './material';
import { callModel, isUpstreamError, iterateUpstream } from './model';
import { ConversationsService } from '../conversations/conversations.service';
import { AgentChatRunner } from './agent/runner';
import { agentEnabled, agentReasoningEffort } from '../../ai/env';

@Injectable()
export class ChatService {
  private readonly logger = new Logger('AgentsChat');

  constructor(
    private readonly rag: RagPort,
    private readonly conversations: ConversationsService,
    private readonly prompts: PromptsService,
    private readonly tools: ChatToolChooser,
    @Inject(CHAT_MODEL) private readonly model: ChatModelPort,
    private readonly agent: AgentChatRunner,
  ) {}

  status() {
    const rag = this.rag.status();
    const deep = aiConfigured() && agentEnabled();
    return {
      enabled: aiConfigured(),
      model: aiModel(),
      rag: rag.enabled,
      embeddingModel: rag.embeddingModel,
      deep,
      clientTools: deep,
      ...(deep
        ? {
            reasoningEfforts: ['low', 'high', 'max'] as const,
            defaultReasoningEffort: agentReasoningEffort(),
          }
        : {}),
    };
  }

  async complete(payload: unknown): Promise<AgentChatResult> {
    this.assertConfigured();
    const input = parseChatInput(payload);
    if (input.mode === 'deep' && agentEnabled()) {
      return this.agent.complete(input, payload);
    }
    const session = await this.beginSession(input, payload);
    const prepared = await prepareTurn(
      this.deps(),
      { ...input, messages: session.messages },
      payload,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    try {
      let reply = '';
      let usage = prepared.toolUsage;
      try {
        const first = await callModel(
          this.model,
          this.logger,
          prepared.imageUrls.length ? prepared.withVision : prepared.textOnly,
          controller.signal,
          true,
        );
        reply = first.text;
        usage = addModelUsage(usage, first.usage);
      } catch (err) {
        if (prepared.imageUrls.length && isUpstreamError(err)) {
          const fallback = await callModel(
            this.model,
            this.logger,
            prepared.textOnly,
            controller.signal,
            true,
          );
          reply = fallback.text;
          usage = addModelUsage(usage, fallback.usage);
        } else {
          throw err;
        }
      }
      if (!reply) {
        rpcFail(502, 'AI_EMPTY');
      }
      const trimmed = linkifyBareCitations(reply.slice(0, 12000));
      await this.persistTurn(session, input, trimmed, prepared.sources);
      const result: AgentChatResult = {
        reply: trimmed,
        conversationId: session.conversation.id,
        ...(usage ? { usage } : {}),
      };
      if (prepared.sources.length) {
        result.sources = prepared.sources;
      }
      return result;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        rpcFail(504, 'AI_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async *streamEvents(payload: unknown, signal?: AbortSignal): AsyncGenerator<AgentChatStreamEvent> {
    this.assertConfigured();
    const input = parseChatInput(payload);
    if (input.mode === 'deep' && agentEnabled()) {
      yield* this.agent.stream(input, payload, signal);
      return;
    }
    const session = await this.beginSession(input, payload);
    const lastUser = [...session.messages].reverse().find((item) => item.role === 'user');
    if (!lastUser) {
      rpcFail(400, '请先写一条问题');
    }
    const turnPromise = this.conversations.startTurn({
      conversation: session.conversation,
      userContent: lastUser.content,
      attachments: input.attachments,
    });
    const preparedPromise = prepareTurn(
      this.deps(),
      { ...input, messages: session.messages },
      payload,
    );
    yield { conversationId: session.conversation.id };
    let turn: { assistantMessageId: string; userMessageId: string };
    let prepared: Awaited<typeof preparedPromise>;
    try {
      [turn, prepared] = await Promise.all([turnPromise, preparedPromise]);
    } catch (err) {
      const started = await turnPromise.then(
        (value) => value,
        () => null,
      );
      if (started) {
        await this.conversations.discardEmptyTurn(started);
      }
      throw err;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    let reply = '';
    let writeChain = Promise.resolve();
    let lastQueued = '';
    let lastAt = 0;
    const flush = (force: boolean, withSources: boolean) => {
      const content = reply.slice(0, 12000);
      if (!content) {
        return;
      }
      const now = Date.now();
      if (!force && (content === lastQueued || now - lastAt < 400)) {
        return;
      }
      lastAt = now;
      lastQueued = content;
      const sources = withSources ? prepared.sources : undefined;
      writeChain = writeChain.catch(() => undefined).then(() =>
        this.conversations.finishAssistant(turn.assistantMessageId, content, sources),
      );
    };
    const spent: { usage: ModelUsage | null } = { usage: prepared.toolUsage };
    try {
      try {
        for await (const delta of iterateUpstream(
          this.model,
          this.logger,
          prepared.imageUrls.length ? prepared.withVision : prepared.textOnly,
          controller.signal,
          spent,
          true,
        )) {
          reply += delta;
          yield { delta };
          flush(false, false);
        }
      } catch (err) {
        if (prepared.imageUrls.length && reply === '' && isUpstreamError(err)) {
          for await (const delta of iterateUpstream(
            this.model,
            this.logger,
            prepared.textOnly,
            controller.signal,
            spent,
            true,
          )) {
            reply += delta;
            yield { delta };
            flush(false, false);
          }
        } else {
          throw err;
        }
      }
      if (!reply) {
        rpcFail(502, 'AI_EMPTY');
      }
      reply = linkifyBareCitations(reply.slice(0, 12000));
      flush(true, true);
      await writeChain;
      yield {
        reply,
        conversationId: session.conversation.id,
        ...(prepared.sources.length ? { sources: prepared.sources } : {}),
        ...(spent.usage ? { usage: spent.usage } : {}),
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        rpcFail(504, 'AI_TIMEOUT');
      }
      throw err;
    } finally {
      if (reply) {
        flush(true, false);
        await writeChain;
      } else {
        await this.conversations.discardEmptyTurn(turn);
      }
      clearTimeout(timer);
    }
  }

  /** @deprecated 保留给旧测试；走 complete */
  async run(input: AgentChatInput, rawPayload?: unknown): Promise<AgentChatResult> {
    return this.complete({ ...input, ...(asRecord(rawPayload) as object) });
  }

  assertConfigured() {
    if (!aiConfigured()) {
      rpcFail(503, 'AI_NOT_CONFIGURED');
    }
  }

  private async beginSession(input: AgentChatInput, rawPayload: unknown) {
    const actor = this.conversations.requireActor(rawPayload);
    const conversation = await this.conversations.resolveForChat({
      conversationId: input.conversationId,
      bizCode: actor.bizCode,
      userId: actor.userId,
      accountId: actor.accountId,
    });
    const history = await this.conversations.loadHistory(conversation.id);
    const messages = sanitizeChatHistory(
      this.conversations.mergeHistory(history, input.messages),
    );
    if (!messages.length || messages[messages.length - 1]?.role !== 'user') {
      rpcFail(400, '请先写一条问题');
    }
    return { conversation, messages, actor };
  }

  private async persistTurn(
    session: {
      conversation: ConversationEntity;
      messages: NormalizedMessage[];
    },
    input: AgentChatInput,
    reply: string,
    sources: AgentRagSource[],
  ) {
    const lastUser = [...session.messages].reverse().find((item) => item.role === 'user');
    if (!lastUser) {
      return;
    }
    await this.conversations.appendTurn({
      conversation: session.conversation,
      userContent: lastUser.content,
      assistantContent: reply,
      attachments: input.attachments,
      sources,
    });
  }

  private deps() {
    return {
      logger: this.logger,
      rag: this.rag,
      prompts: this.prompts,
      tools: this.tools,
    };
  }
}
