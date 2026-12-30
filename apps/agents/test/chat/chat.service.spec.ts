import { RpcException } from '@nestjs/microservices';

jest.mock('@nestjs/typeorm', () => ({
  InjectRepository: () => () => undefined,
  InjectDataSource: () => () => undefined,
  TypeOrmModule: { forFeature: () => ({}) },
}));

import { ChatService } from '../../src/modules/chat/chat.service';
import {
  LIST_TODOS,
  LOOKUP_MATERIAL,
  type ChatToolChooser,
  type ChosenTool,
} from '../../src/modules/chat/tool-choice';
import type { ConversationsService } from '../../src/modules/conversations/conversations.service';
import { PROMPT_CODES } from '../../src/modules/prompts/codes';
import type { PromptsService } from '../../src/modules/prompts/prompts.service';
import type { RagPort } from '../../src/modules/rag/rag-port';
import type { ChatModelPort } from '../../src/ai/chat-model.port';
import type { UpstreamMessage } from '../../src/modules/chat/history';

const PROMPT_BODIES: Record<string, string> = {
  [PROMPT_CODES.chatDefault]: '你是中文写作搭档',
  [PROMPT_CODES.chatRagGrounded]: '只根据下方参考资料回答',
  [PROMPT_CODES.chatRagGroundedOutside]: '先写资料中的定义。以下不是知识库内容',
  [PROMPT_CODES.chatRagGeneral]: '以下不是知识库内容',
  [PROMPT_CODES.chatWeb]: '每条链接都写成 Markdown：[标题](https://地址)',
  [PROMPT_CODES.chatTodo]: '只根据下方「我的待办」回答',
};

function makeConversations(overrides?: Partial<ConversationsService>) {
  const conversation = {
    id: 'conv-1',
    bizCode: 'wiki',
    userId: 'user-1',
    accountId: null,
    title: '新对话',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  return {
    requireActor: jest.fn().mockReturnValue({
      bizCode: 'wiki',
      userId: 'user-1',
      accountId: 'acc-1',
    }),
    resolveForChat: jest.fn().mockResolvedValue(conversation),
    loadHistory: jest.fn().mockResolvedValue([]),
    mergeHistory: jest
      .fn()
      .mockImplementation((_history: unknown, incoming: unknown) => incoming),
    appendTurn: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ConversationsService;
}

function makeModel(reply = '你好'): ChatModelPort & {
  complete: jest.Mock;
  stream: jest.Mock;
} {
  return {
    complete: jest.fn(async () => ({ text: reply, usage: null })),
    stream: jest.fn(async function* () {
      yield reply;
    }),
    chooseTools: jest.fn(async () => ({ toolCalls: [], usage: null })),
  };
}

function makeChat(conversations = makeConversations(), model = makeModel()) {
  const rag = {
    status: () => ({
      enabled: false,
      embeddingModel: 'text-embedding-3-small',
      embeddingDim: 1536,
    }),
    searchForChat: jest.fn().mockResolvedValue([]),
    listTodosForChat: jest.fn().mockResolvedValue({ available: true, items: [] }),
  } as unknown as RagPort & { searchForChat: jest.Mock; listTodosForChat: jest.Mock };
  const prompts = {
    text: jest.fn(async (code: string) => PROMPT_BODIES[code] ?? code),
  } as unknown as PromptsService;
  const tools = {
    choose: jest.fn(async (query: string) => [{ name: LOOKUP_MATERIAL, query }] as ChosenTool[]),
  } as ChatToolChooser & { choose: jest.Mock };
  return {
    chat: new ChatService(rag, conversations, prompts, tools, model, {
      complete: jest.fn(),
      stream: jest.fn(),
    } as never),
    conversations,
    rag,
    tools,
    model,
  };
}

function sentText(messages: UpstreamMessage[]): string {
  return messages
    .map((item) => {
      if (typeof item.content === 'string') {
        return item.content;
      }
      return item.content
        .map((part) => (part.type === 'text' ? part.text : part.image_url.url))
        .join('\n');
    })
    .join('\n');
}

function sessionPayload(body: Record<string, unknown>) {
  return {
    ...body,
    _bizCode: 'wiki',
    _session: { userId: 'user-1', accountId: 'acc-1' },
  };
}

describe('ChatService', () => {
  const originalKey = process.env.AI_API_KEY;

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.AI_API_KEY;
    } else {
      process.env.AI_API_KEY = originalKey;
    }
  });

  it('status hides secrets and reports disabled without a key', () => {
    delete process.env.AI_API_KEY;
    const status = makeChat().chat.status();
    expect(status.enabled).toBe(false);
    expect(status.deep).toBe(false);
    expect(status).not.toHaveProperty('base');
    expect(status).not.toHaveProperty('key');
  });

  it('rejects chat when the key is missing', async () => {
    delete process.env.AI_API_KEY;
    await expect(
      makeChat().chat.complete(
        sessionPayload({ messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toBeInstanceOf(RpcException);
  });

  it('returns a trimmed reply and conversationId, then persists the turn', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, conversations, model } = makeChat(makeConversations(), makeModel('  你好  '));
    const result = await chat.complete(
      sessionPayload({ messages: [{ role: 'user', content: '写一句开场白' }] }),
    );
    expect(result).toEqual({ reply: '你好', conversationId: 'conv-1' });
    expect(conversations.appendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        userContent: '写一句开场白',
        assistantContent: '你好',
      }),
    );
    expect(model.complete).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ web: true }),
    );
  });

  it('falls back to text-only when vision upstream fails', async () => {
    process.env.AI_API_KEY = 'test-key';
    const model = makeModel();
    model.complete
      .mockRejectedValueOnce(Object.assign(new Error('no vision'), { status: 400 }))
      .mockResolvedValueOnce({ text: 'text ok', usage: null });

    const result = await makeChat(makeConversations(), model).chat.complete(
      sessionPayload({
        messages: [{ role: 'user', content: '看图' }],
        attachments: [{ kind: 'image', name: 'a.png', url: 'https://cdn.example/a.png' }],
      }),
    );
    expect(result.reply).toBe('text ok');
    expect(result.conversationId).toBe('conv-1');
    expect(model.complete).toHaveBeenCalledTimes(2);
  });

  it('rejects image attachments that are still base64', async () => {
    process.env.AI_API_KEY = 'test-key';
    await expect(
      makeChat().chat.complete(
        sessionPayload({
          messages: [{ role: 'user', content: '这是什么' }],
          attachments: [{ kind: 'image', name: 'a.png', url: 'data:image/png;base64,iVBORw0KGgo=' }],
        }),
      ),
    ).rejects.toThrow(RpcException);
  });

  it('sends an uploaded image url to the vision model', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, model } = makeChat(makeConversations(), makeModel('图里是发票'));

    const result = await chat.complete(
      sessionPayload({
        messages: [{ role: 'user', content: '这是什么' }],
        attachments: [{ kind: 'image', name: 'a.png', url: 'https://cdn.example/a.png' }],
      }),
    );

    expect(result.reply).toBe('图里是发票');
    const messages = model.complete.mock.calls[0][0] as UpstreamMessage[];
    const sent = JSON.stringify(messages);
    expect(sent).toContain('https://cdn.example/a.png');
    expect(sent).toContain('【图片：a.png】');
    expect(sent).not.toContain('data:image');
    expect(sent).not.toContain('发票金额');
  });

  it('keeps wiki sources when the question asks for an outside definition', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, model } = makeChat(
      makeConversations(),
      makeModel('资料加上通用定义'),
    );
    rag.searchForChat.mockResolvedValue([
      { docId: '2', title: 'Fiber详解', slug: 'fiber', chunkIndex: 0, content: 'Fiber 把渲染拆成单元', score: 0.8, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '网上是怎么定义的' }] }),
    );

    expect(result.sources?.map((item) => item.title)).toEqual(['Fiber详解']);
    const sent = sentText(model.complete.mock.calls[0][0] as UpstreamMessage[]);
    expect(sent).toContain('Fiber 把渲染拆成单元');
    expect(sent).toContain('以下不是知识库内容');
    expect(model.complete.mock.calls[0][1]).toEqual(expect.objectContaining({ web: true }));
  });

  it('lets Flash search the web instead of injecting SearXNG hits', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, model } = makeChat(makeConversations(), makeModel('综合'));
    rag.searchForChat.mockResolvedValue([
      { docId: '2', title: 'Fiber详解', slug: 'fiber', chunkIndex: 0, content: 'Fiber 把渲染拆成单元', score: 0.8, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: 'Fiber 是什么' }] }),
    );

    expect(result.sources?.map((item) => item.title)).toEqual(['Fiber详解']);
    const sent = sentText(model.complete.mock.calls[0][0] as UpstreamMessage[]);
    expect(sent).toContain('Fiber 把渲染拆成单元');
    expect(sent).not.toContain('【网上结果】');
    expect(model.complete.mock.calls[0][1]).toEqual(expect.objectContaining({ web: true }));
  });

  it('searches the library for a bare topic such as a heap algorithm', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, model } = makeChat(
      makeConversations(),
      makeModel('最小堆是完全二叉树'),
    );
    rag.searchForChat.mockResolvedValue([
      { docId: '3', title: '堆', slug: 'heap', chunkIndex: 0, content: '最小堆的根是最小值', score: 0.8, sourceType: 'editorjs' },
    ]);

    await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '最小堆算法' }] }),
    );

    expect(rag.searchForChat).toHaveBeenCalled();
    expect(rag.listTodosForChat).not.toHaveBeenCalled();
    expect(sentText(model.complete.mock.calls[0][0] as UpstreamMessage[])).toContain('最小堆的根是最小值');
  });

  it('answers small talk without the knowledge-base miss line', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, tools, model } = makeChat();
    tools.choose.mockResolvedValue([]);

    await chat.complete(sessionPayload({ rag: true, messages: [{ role: 'user', content: '你好呀' }] }));

    expect(rag.searchForChat).not.toHaveBeenCalled();
    expect(rag.listTodosForChat).not.toHaveBeenCalled();
    expect(sentText(model.complete.mock.calls[0][0] as UpstreamMessage[])).not.toContain('以下不是知识库内容');
  });

  it('answers a personal task from the todo list', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, tools, model } = makeChat(
      makeConversations(),
      makeModel('你有一项待办'),
    );
    tools.choose.mockImplementation(async (query: string) => [{ name: LIST_TODOS, query }]);
    rag.listTodosForChat.mockResolvedValue({
      available: true,
      items: [{ title: '交报告', status: 'pending', startsAt: '', dueAt: '2026-11-30', content: '' }],
    });

    await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '我的任务有哪些' }] }),
    );

    expect(rag.searchForChat).not.toHaveBeenCalled();
    expect(rag.listTodosForChat).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending,in_progress' }),
    );
    const sent = sentText(model.complete.mock.calls[0][0] as UpstreamMessage[]);
    expect(sent).toContain('只根据下方「我的待办」回答');
    expect(sent).toContain('交报告');
    expect(sent).not.toContain('以下不是知识库内容');
  });

  it('drops weak hits without the knowledge-base miss line', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, model } = makeChat(makeConversations(), makeModel('一般说明'));
    rag.searchForChat.mockResolvedValue([
      { docId: '1', title: 'React源码学习', slug: 'react', chunkIndex: 0, content: '待办：Fiber详解', score: 0.2, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: 'Fiber 详情包含哪些' }] }),
    );

    expect(result.sources).toBeUndefined();
    const sent = sentText(model.complete.mock.calls[0][0] as UpstreamMessage[]);
    expect(sent).not.toContain('以下不是知识库内容');
    expect(sent).not.toContain('待办：Fiber详解');
  });

  it('still asks Flash to search when the library score is too low', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, model } = makeChat(makeConversations(), makeModel('按网上的时间'));
    rag.searchForChat.mockResolvedValue([
      { docId: '1', title: '弱标题', slug: 'weak', chunkIndex: 0, content: '只有标题', score: 0.2, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '香港迪士尼的开放时间' }] }),
    );

    expect(result.sources).toBeUndefined();
    const sent = sentText(model.complete.mock.calls[0][0] as UpstreamMessage[]);
    expect(sent).not.toContain('【网上结果】');
    expect(sent).not.toContain('以下不是知识库内容');
    expect(sent).not.toContain('只有标题');
    expect(model.complete.mock.calls[0][1]).toEqual(expect.objectContaining({ web: true }));
  });

  it('reads todos and the library when both tools are chosen', async () => {
    process.env.AI_API_KEY = 'test-key';
    const { chat, rag, tools, model } = makeChat(
      makeConversations(),
      makeModel('先看任务再看制度'),
    );
    tools.choose.mockImplementation(async (query: string) => [
      { name: LIST_TODOS, query },
      { name: LOOKUP_MATERIAL, query },
    ]);
    rag.listTodosForChat.mockResolvedValue({
      available: true,
      items: [{ title: '交报告', status: 'pending', startsAt: '', dueAt: '', content: '' }],
    });
    rag.searchForChat.mockResolvedValue([
      { docId: '4', title: '报销制度', slug: 'expense', chunkIndex: 0, content: '发票贴在后面', score: 0.8, sourceType: 'editorjs' },
    ]);

    await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '我待办里的报销按文档怎么做' }] }),
    );

    expect(rag.listTodosForChat).toHaveBeenCalled();
    expect(rag.searchForChat).toHaveBeenCalled();
    const sent = sentText(model.complete.mock.calls[0][0] as UpstreamMessage[]);
    expect(sent).toContain('交报告');
    expect(sent).toContain('发票贴在后面');
  });

  it('maps upstream HTTP errors to AI_UPSTREAM_*', async () => {
    process.env.AI_API_KEY = 'test-key';
    const model = makeModel();
    model.complete.mockRejectedValue(Object.assign(new Error('rate limited'), { status: 429 }));

    await expect(
      makeChat(makeConversations(), model).chat.complete(
        sessionPayload({ messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({
      error: { status: 502, message: 'AI_UPSTREAM_429' },
    });
  });
});
