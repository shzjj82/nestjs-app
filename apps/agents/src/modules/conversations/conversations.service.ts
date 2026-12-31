import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type {
  AgentChatAttachment,
  AgentChatRole,
  AgentConversationDetail,
  AgentConversationInfo,
  AgentConversationListResult,
  AgentConversationMessageInfo,
  AgentRagSource,
  AgentTurnTrace,
} from '@app/common';
import { toPage } from '@app/common';
import { Repository } from 'typeorm';
import { requireBizCode } from '../../support/biz-code';
import { asRecord, optionalString, requiredString, rpcFail } from '@app/common';
import { ConversationMessageEntity } from './entity/message.entity';
import { ConversationEntity } from './entity/conversation.entity';
import { sanitizeChatHistory, type NormalizedMessage } from '../chat/messages';
import {
  compareConversationMessages,
  mergeConversationHistory,
} from './history';

@Injectable()
export class ConversationsService {
  constructor(
    @InjectRepository(ConversationEntity)
    private readonly conversations: Repository<ConversationEntity>,
    @InjectRepository(ConversationMessageEntity)
    private readonly messages: Repository<ConversationMessageEntity>,
  ) {}

  async list(payload: unknown): Promise<AgentConversationListResult> {
    const { bizCode, userId } = this.requireActor(payload);
    const data = asRecord(payload);
    const { page, pageSize, skip } = toPage(data.page, data.pageSize);
    const [rows, total] = await this.conversations.findAndCount({
      where: { bizCode, userId },
      order: { updatedAt: 'DESC' },
      skip,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toInfo(row)),
      total,
      page,
      pageSize,
    };
  }

  async findOne(payload: unknown): Promise<AgentConversationDetail> {
    const { bizCode, userId } = this.requireActor(payload);
    const id = requiredString(asRecord(payload).id, 'id');
    const row = await this.requireOwned(id, bizCode, userId);
    const messages = await this.messages.find({
      where: { conversationId: row.id },
    });
    return {
      ...this.toInfo(row),
      messages: messages
        .slice()
        .sort(compareConversationMessages)
        .filter((item) => item.content.trim())
        .map((item) => this.toMessage(item)),
    };
  }

  async rename(payload: unknown): Promise<AgentConversationInfo> {
    const { bizCode, userId } = this.requireActor(payload);
    const data = asRecord(payload);
    const id = requiredString(data.id, 'id');
    const title = requiredString(data.title, 'title').slice(0, 120);
    const row = await this.requireOwned(id, bizCode, userId);
    row.title = title;
    return this.toInfo(await this.conversations.save(row));
  }

  async remove(payload: unknown): Promise<{ ok: true }> {
    const { bizCode, userId } = this.requireActor(payload);
    const id = requiredString(asRecord(payload).id, 'id');
    const row = await this.requireOwned(id, bizCode, userId);
    await this.conversations.remove(row);
    return { ok: true };
  }

  async resolveForChat(input: {
    conversationId: string | undefined;
    bizCode: string;
    userId: string;
    accountId?: string;
  }): Promise<ConversationEntity> {
    if (input.conversationId) {
      return this.requireOwned(input.conversationId, input.bizCode, input.userId);
    }
    return this.conversations.save(
      this.conversations.create({
        bizCode: input.bizCode,
        userId: input.userId,
        accountId: input.accountId ?? null,
        title: '新对话',
      }),
    );
  }

  async loadHistory(conversationId: string): Promise<NormalizedMessage[]> {
    const rows = await this.messages.find({
      select: ['id', 'role', 'content', 'createdAt'],
      where: { conversationId },
      order: { createdAt: 'ASC' },
    });
    return sanitizeChatHistory(
      rows
        .slice()
        .sort(compareConversationMessages)
        .map((row) => ({
          role: row.role,
          content: row.content,
        })),
    );
  }

  mergeHistory(
    history: NormalizedMessage[],
    incoming: NormalizedMessage[],
  ): NormalizedMessage[] {
    return mergeConversationHistory(history, incoming);
  }

  /** 回复还没生成就把提问记下，并占一条助手消息，后面只更新这条。 */
  async startTurn(input: {
    conversation: ConversationEntity;
    userContent: string;
    attachments?: AgentChatAttachment[];
  }): Promise<{ assistantMessageId: string; userMessageId: string }> {
    const { conversation } = input;
    const isFirst = !(await this.messages.exist({
      where: { conversationId: conversation.id },
    }));
    const user = await this.messages.save(
      this.messages.create({
        conversationId: conversation.id,
        role: 'user' as AgentChatRole,
        content: input.userContent,
        attachments: input.attachments?.length ? input.attachments : null,
        sources: null,
      }),
    );
    const assistant = await this.messages.save(
      this.messages.create({
        conversationId: conversation.id,
        role: 'assistant' as AgentChatRole,
        content: '',
        attachments: null,
        sources: null,
      }),
    );
    if (isFirst || conversation.title === '新对话') {
      conversation.title = input.userContent.replace(/\s+/g, ' ').trim().slice(0, 40) || '新对话';
    }
    conversation.updatedAt = new Date();
    await this.conversations.save(conversation);
    return { assistantMessageId: assistant.id, userMessageId: user.id };
  }

  async discardEmptyTurn(turn: {
    assistantMessageId: string;
    userMessageId: string;
  }): Promise<void> {
    const assistant = await this.messages.findOne({
      where: { id: turn.assistantMessageId },
    });
    if (!assistant || assistant.content.trim()) {
      return;
    }
    await this.messages.remove(assistant);
    const user = await this.messages.findOne({
      where: { id: turn.userMessageId },
    });
    if (user) {
      await this.messages.remove(user);
    }
  }

  /** 把已经生成的回复写回占位消息。sources 不传则保留原来的引用。 */
  async finishAssistant(
    assistantMessageId: string,
    content: string,
    sources?: AgentRagSource[],
    trace?: AgentTurnTrace | null,
  ): Promise<void> {
    const row = await this.messages.findOne({ where: { id: assistantMessageId } });
    if (!row) {
      return;
    }
    row.content = content;
    if (sources !== undefined) {
      row.sources = sources.length ? sources : null;
    }
    if (trace !== undefined) {
      row.trace = trace;
    }
    await this.messages.save(row);
    await this.conversations.update({ id: row.conversationId }, { updatedAt: new Date() });
  }

  async appendTurn(input: {
    conversation: ConversationEntity;
    userContent: string;
    assistantContent: string;
    attachments?: AgentChatAttachment[];
    sources?: AgentRagSource[];
  }): Promise<void> {
    const { conversation } = input;
    const isFirst = !(await this.messages.exist({
      where: { conversationId: conversation.id },
    }));
    await this.messages.save([
      this.messages.create({
        conversationId: conversation.id,
        role: 'user' as AgentChatRole,
        content: input.userContent,
        attachments: input.attachments?.length ? input.attachments : null,
        sources: null,
      }),
      this.messages.create({
        conversationId: conversation.id,
        role: 'assistant' as AgentChatRole,
        content: input.assistantContent,
        attachments: null,
        sources: input.sources?.length ? input.sources : null,
      }),
    ]);
    if (isFirst || conversation.title === '新对话') {
      conversation.title =
        input.userContent.replace(/\s+/g, ' ').trim().slice(0, 40) || '新对话';
    }
    conversation.updatedAt = new Date();
    await this.conversations.save(conversation);
  }

  requireActor(payload: unknown): {
    bizCode: string;
    userId: string;
    accountId?: string;
  } {
    const bizCode = requireBizCode(payload);
    const session = asRecord(asRecord(payload)._session);
    const userId = optionalString(session.userId);
    if (!userId) {
      rpcFail(401, '需要登录会话');
    }
    return {
      bizCode,
      userId,
      accountId: optionalString(session.accountId),
    };
  }

  private async requireOwned(
    id: string,
    bizCode: string,
    userId: string,
  ): Promise<ConversationEntity> {
    const row = await this.conversations.findOne({ where: { id } });
    if (!row || row.bizCode !== bizCode || row.userId !== userId) {
      rpcFail(404, '会话不存在');
    }
    return row;
  }

  private toInfo(row: ConversationEntity): AgentConversationInfo {
    return {
      id: row.id,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toMessage(row: ConversationMessageEntity): AgentConversationMessageInfo {
    const timeline =
      Array.isArray(row.trace?.timeline) && row.trace.timeline.length
        ? row.trace.timeline
        : undefined;
    const durationMs =
      typeof row.trace?.durationMs === 'number' && row.trace.durationMs > 0
        ? row.trace.durationMs
        : undefined;
    return {
      id: row.id,
      role: row.role,
      content: row.content,
      attachments: row.attachments,
      sources: row.sources,
      createdAt: row.createdAt.toISOString(),
      ...(row.trace?.reasoning ? { reasoning: row.trace.reasoning.slice(0, 4000) } : {}),
      ...(row.trace?.steps?.length ? { steps: row.trace.steps } : {}),
      ...(timeline ? { timeline } : {}),
      ...(durationMs ? { durationMs } : {}),
    };
  }

  /** 深度模式回放：用户原文，加上上一轮保存的工具过程。 */
  async loadAgentRows(conversationId: string): Promise<ConversationMessageEntity[]> {
    const rows = await this.messages.find({ where: { conversationId } });
    return rows.slice().sort(compareConversationMessages);
  }

  /** 重新回答时清掉上一轮助手正文，保留提问。 */
  async resetLastAssistant(conversationId: string): Promise<string | null> {
    const rows = await this.loadAgentRows(conversationId);
    const last = rows[rows.length - 1];
    if (!last || last.role !== 'assistant') {
      return null;
    }
    last.content = '';
    last.sources = null;
    last.trace = null;
    await this.messages.save(last);
    return last.id;
  }
}
