import { Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import type {
  AgentChatInput,
  AgentChatResult,
  AgentChatStreamEvent,
  AgentRagSource,
} from '@app/common';
import {
  addModelUsage,
  asRecord,
  collapseWikiSources,
  linkifyBareCitations,
  readModelUsage,
  rpcFail,
  type ModelUsage,
} from '@app/common';
import type { ConversationEntity } from '../conversations/entity/conversation.entity';
import { RagPort } from '../rag/rag-port';
import { aiApiBase, aiApiKey, aiConfigured, aiModel, aiTimeoutMs } from '../../ai/env';
import { parseChatInput } from './input';
import { PROMPT_CODES } from '../prompts/codes';
import { PromptsService } from '../prompts/prompts.service';
import {
  ChatToolChooser,
  LIST_TODOS,
  LOOKUP_MATERIAL,
  type ChosenTool,
} from './tool-choice';
import {
  applyRagPolicy,
  buildHistoryMessages,
  contextAppendix,
  describeAttachments,
  todoListAppendix,
  todoStatusFilter,
  webResultsAppendix,
  type NormalizedMessage,
  type UpstreamMessage,
} from './messages';
import { searchWeb } from './web-search';
import { contentFromUpstreamData, splitSseBlocks } from './upstream';
import { ConversationsService } from '../conversations/conversations.service';

@Injectable()
export class ChatService {
  private readonly logger = new Logger('AgentsChat');

  constructor(
    private readonly rag: RagPort,
    private readonly conversations: ConversationsService,
    private readonly prompts: PromptsService,
    private readonly tools: ChatToolChooser,
  ) {}

  status() {
    const rag = this.rag.status();
    return {
      enabled: aiConfigured(),
      model: aiModel(),
      rag: rag.enabled,
      embeddingModel: rag.embeddingModel,
    };
  }

  async complete(payload: unknown): Promise<AgentChatResult> {
    this.assertConfigured();
    const input = parseChatInput(payload);
    const session = await this.beginSession(input, payload);
    const prepared = await this.prepare(
      { ...input, messages: session.messages },
      payload,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    try {
      let reply = '';
      let usage = prepared.toolUsage;
      try {
        const first = await this.callModel(
          prepared.imageUrls.length ? prepared.withVision : prepared.textOnly,
          controller.signal,
          false,
        );
        reply = first.text;
        usage = addModelUsage(usage, first.usage);
      } catch (err) {
        if (prepared.imageUrls.length && isUpstreamError(err)) {
          const fallback = await this.callModel(prepared.textOnly, controller.signal, false);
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

  async *streamEvents(payload: unknown): AsyncGenerator<AgentChatStreamEvent> {
    this.assertConfigured();
    const input = parseChatInput(payload);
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
    const preparedPromise = this.prepare(
      { ...input, messages: session.messages },
      payload,
    );
    yield { conversationId: session.conversation.id };
    const [turn, prepared] = await Promise.all([turnPromise, preparedPromise]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiTimeoutMs());
    let reply = '';
    let writeChain = Promise.resolve();
    let lastQueued = '';
    let lastAt = 0;
    const flush = (force: boolean, withSources: boolean) => {
      const content = reply.slice(0, 12000);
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
        for await (const delta of this.iterateUpstream(
          prepared.imageUrls.length ? prepared.withVision : prepared.textOnly,
          controller.signal,
          spent,
        )) {
          reply += delta;
          yield { delta };
          flush(false, false);
        }
      } catch (err) {
        if (prepared.imageUrls.length && reply === '' && isUpstreamError(err)) {
          for await (const delta of this.iterateUpstream(prepared.textOnly, controller.signal, spent)) {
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
      flush(true, false);
      await writeChain;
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
    const messages = this.conversations.mergeHistory(history, input.messages);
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

  private async prepare(input: AgentChatInput, rawPayload: unknown) {
    const attachments = input.attachments ?? [];
    const { imageUrls } = describeAttachments(attachments);
    let appendix = contextAppendix(attachments);
    const systemTask = input.system?.trim()
      ? Promise.resolve(input.system.trim())
      : this.prompts.text(PROMPT_CODES.chatDefault);
    const lastUser = [...input.messages].reverse().find((item) => item.role === 'user');
    const query = lastUser?.content?.trim() ?? '';
    const [baseSystem, choice] = await Promise.all([
      systemTask,
      query ? this.tools.choose(query) : Promise.resolve([] as ChosenTool[]),
    ]);
    const chosen = toolsOf(choice);
    const toolUsage = usageOf(choice);
    let system = baseSystem;
    let sources: AgentRagSource[] = [];
    const lookup = chosen.find((item) => item.name === LOOKUP_MATERIAL);
    const todos = chosen.find((item) => item.name === LIST_TODOS);
    const [material, todoBlock] = await Promise.all([
      lookup && input.rag === true
        ? this.collectMaterial(rawPayload, lookup.query || query, input.ragTopK)
        : Promise.resolve(null),
      todos ? this.collectTodos(rawPayload, query) : Promise.resolve(null),
    ]);
    if (material) {
      if (material.prompts.length) {
        system = [system, ...material.prompts].join('\n\n');
      }
      if (material.appendix) {
        appendix = [appendix, material.appendix].filter(Boolean).join('\n\n');
      }
      sources = collapseWikiSources(material.sources);
    }
    if (todoBlock) {
      system = `${system}\n\n${todoBlock.prompt}`;
      appendix = [appendix, todoBlock.appendix].filter(Boolean).join('\n\n');
    }

    return {
      imageUrls,
      sources,
      toolUsage,
      withVision: buildHistoryMessages(system, input.messages, appendix, imageUrls, true),
      textOnly: buildHistoryMessages(system, input.messages, appendix, imageUrls, false),
    };
  }

  private async collectMaterial(payload: unknown, query: string, topK?: number) {
    const [found, web, promptBodies] = await Promise.all([
      this.rag.searchForChat({
        payload: asRecord(payload),
        query,
        topK,
      }),
      this.lookupWeb(query),
      this.ragPromptBodies(),
    ]);
    const policy = applyRagPolicy(found, query);
    const prompts: string[] = [];
    const parts: string[] = [];
    if (policy.mode === 'grounded') {
      prompts.push(promptBodies[policy.promptCode]);
      if (policy.context) {
        parts.push(policy.context);
      }
    }
    if (web.length) {
      prompts.push(promptBodies[PROMPT_CODES.chatWeb]);
      parts.push(webResultsAppendix(web));
    }
    return {
      prompts,
      appendix: parts.join('\n\n'),
      sources: policy.mode === 'grounded' ? policy.sources : [],
    };
  }

  private async collectTodos(payload: unknown, query: string) {
    const [todos, prompt] = await Promise.all([
      this.rag.listTodosForChat({
        payload: asRecord(payload),
        status: todoStatusFilter(query),
      }),
      this.prompts.text(PROMPT_CODES.chatTodo),
    ]);
    return {
      prompt,
      appendix: todoListAppendix(todos.items, todos.available),
    };
  }

  private async ragPromptBodies(): Promise<Record<string, string>> {
    const codes = [
      PROMPT_CODES.chatRagGrounded,
      PROMPT_CODES.chatRagGroundedOutside,
      PROMPT_CODES.chatWeb,
    ];
    const bodies = await Promise.all(codes.map((code) => this.prompts.text(code)));
    return Object.fromEntries(codes.map((code, index) => [code, bodies[index]]));
  }

  private async lookupWeb(query: string) {
    try {
      return await searchWeb(query);
    } catch (err) {
      this.logger.warn(`web search failed: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  private async callModel(
    messages: UpstreamMessage[],
    signal: AbortSignal,
    stream: boolean,
  ): Promise<{ text: string; usage: ModelUsage | null }> {
    const res = await this.postCompletions(messages, signal, stream);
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

  private async *iterateUpstream(
    messages: UpstreamMessage[],
    signal: AbortSignal,
    spent: { usage: ModelUsage | null },
  ): AsyncGenerator<string> {
    const res = await this.postCompletions(messages, signal, true);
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

  private async postCompletions(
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
      this.logger.error(`AI upstream error ${res.status} ${detail.slice(0, 500)}`);
      rpcFail(502, `AI_UPSTREAM_${res.status}`);
    }
    return res;
  }
}

function parseJson(data: string): unknown {
  if (!data || data === '[DONE]') return null;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return null;
  }
}

/** 测试里 choose 仍返回工具数组；正式调用返回工具和这次选择花掉的 token。 */
function toolsOf(value: ChosenTool[] | { tools?: ChosenTool[] }): ChosenTool[] {
  return Array.isArray(value) ? value : (value.tools ?? []);
}

function usageOf(value: ChosenTool[] | { usage?: ModelUsage | null }): ModelUsage | null {
  return Array.isArray(value) ? null : (value.usage ?? null);
}

function isUpstreamError(err: unknown): boolean {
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
