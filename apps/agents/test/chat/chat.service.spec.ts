import { RpcException } from '@nestjs/microservices';

jest.mock('@nestjs/typeorm', () => ({
  InjectRepository: () => () => undefined,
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

function makeChat(conversations = makeConversations()) {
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
  const ocr = {
    textsForChat: jest.fn(async (images: unknown[]) => images.map(() => '')),
  };
  return {
    chat: new ChatService(rag, conversations, prompts, tools, ocr as never),
    conversations,
    rag,
    tools,
    ocr,
  };
}

function sentSystem(fetchMock: jest.Mock): string {
  const body = JSON.parse(String(fetchMock.mock.calls[0][1].body)) as {
    messages: Array<{ role: string; content: string }>;
  };
  return body.messages.map((item) => (typeof item.content === 'string' ? item.content : '')).join('\n');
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
  const originalSearx = process.env.SEARXNG_URL;
  const originalFetch = global.fetch;

  beforeEach(() => {
    delete process.env.SEARXNG_URL;
  });

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.AI_API_KEY;
    } else {
      process.env.AI_API_KEY = originalKey;
    }
    if (originalSearx === undefined) {
      delete process.env.SEARXNG_URL;
    } else {
      process.env.SEARXNG_URL = originalSearx;
    }
    global.fetch = originalFetch;
  });

  it('status hides secrets and reports disabled without a key', () => {
    delete process.env.AI_API_KEY;
    const status = makeChat().chat.status();
    expect(status.enabled).toBe(false);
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
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '  你好  ' } }] }),
    }) as unknown as typeof fetch;

    const { chat, conversations } = makeChat();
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
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/chat\/completions$/),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test-key',
        }),
      }),
    );
  });

  it('falls back to text-only when vision upstream fails', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => 'no vision',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'text ok' } }] }),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await makeChat().chat.complete(
      sessionPayload({
        messages: [{ role: 'user', content: '看图' }],
        attachments: [{ kind: 'image', name: 'a.png', url: 'https://cdn.example/a.png' }],
      }),
    );
    expect(result.reply).toBe('text ok');
    expect(result.conversationId).toBe('conv-1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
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

  it('reads an uploaded image url and keeps ocr text in the prompt', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '图里是发票' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, ocr } = makeChat();
    ocr.textsForChat.mockResolvedValue(['发票金额 12']);

    const result = await chat.complete(
      sessionPayload({
        messages: [{ role: 'user', content: '这是什么' }],
        attachments: [{ kind: 'image', name: 'a.png', url: 'https://cdn.example/a.png' }],
      }),
    );

    expect(result.reply).toBe('图里是发票');
    expect(ocr.textsForChat).toHaveBeenCalledWith([{ url: 'https://cdn.example/a.png' }]);
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1].body)) as {
      messages: Array<{
        role: string;
        content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
      }>;
    };
    const last = sent.messages.at(-1);
    const text = Array.isArray(last?.content)
      ? last.content.find((part) => part.type === 'text')?.text ?? ''
      : String(last?.content ?? '');
    expect(text).toContain('发票金额 12');
    expect(JSON.stringify(sent)).toContain('https://cdn.example/a.png');
    expect(JSON.stringify(sent)).not.toContain('data:image');
  });

  it('uses wiki pages only when the retrieval score is high enough', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '根据资料' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag } = makeChat();
    rag.searchForChat.mockResolvedValue([
      { docId: '1', title: '弱标题', slug: 'weak', chunkIndex: 0, content: '只有标题', score: 0.2, sourceType: 'editorjs' },
      { docId: '2', title: 'Fiber详解', slug: 'fiber', chunkIndex: 0, content: 'Fiber 把渲染拆成单元', score: 0.8, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: 'Fiber 是什么' }] }),
    );

    expect(result.sources?.map((item) => item.title)).toEqual(['Fiber详解']);
    const sent = sentSystem(fetchMock);
    expect(sent).toContain('只根据下方参考资料');
    expect(sent).toContain('Fiber 把渲染拆成单元');
    expect(sent).not.toContain('只有标题');
    expect(sent).not.toContain('以下不是知识库内容');
  });

  it('adds a labeled general definition when the user asks how it is defined online', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '资料加上通用定义' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag } = makeChat();
    rag.searchForChat.mockResolvedValue([
      { docId: '2', title: 'Fiber详解', slug: 'fiber', chunkIndex: 0, content: 'Fiber 把渲染拆成单元', score: 0.8, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '网上是怎么定义的' }] }),
    );

    expect(result.sources?.map((item) => item.title)).toEqual(['Fiber详解']);
    const sent = sentSystem(fetchMock);
    expect(sent).toContain('Fiber 把渲染拆成单元');
    expect(sent).toContain('以下不是知识库内容');
  });

  it('puts SearXNG hits next to the wiki pages', async () => {
    process.env.AI_API_KEY = 'test-key';
    process.env.SEARXNG_URL = 'http://127.0.0.1:8888';
    const fetchMock = jest
      .fn()
      .mockImplementation(async (url: string) => {
        if (String(url).includes('/search')) {
          return {
            ok: true,
            json: async () => ({
              results: [
                { title: 'React Fiber', url: 'https://react.dev/fiber', content: 'A unit of work' },
                { title: 'skip', url: 'not-a-url', content: 'no' },
              ],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: '综合' } }] }),
        };
      });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag } = makeChat();
    rag.searchForChat.mockResolvedValue([
      { docId: '2', title: 'Fiber详解', slug: 'fiber', chunkIndex: 0, content: 'Fiber 把渲染拆成单元', score: 0.8, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: 'Fiber 是什么' }] }),
    );

    expect(result.sources?.map((item) => item.title)).toEqual(['Fiber详解']);
    const chatCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/chat/completions'));
    const body = JSON.parse(String(chatCall?.[1].body)) as {
      messages: Array<{ content: string | unknown }>;
    };
    const sent = body.messages.map((item) => (typeof item.content === 'string' ? item.content : '')).join('\n');
    expect(sent).toContain('Fiber 把渲染拆成单元');
    expect(sent).toContain('【网上结果】');
    expect(sent).toContain('[React Fiber](https://react.dev/fiber)');
    expect(sent).toContain('[标题](https://地址)');
    expect(sent).not.toContain('not-a-url');
  });

  it('searches the library for a bare topic such as a heap algorithm', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '最小堆是完全二叉树' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag } = makeChat();
    rag.searchForChat.mockResolvedValue([
      { docId: '3', title: '堆', slug: 'heap', chunkIndex: 0, content: '最小堆的根是最小值', score: 0.8, sourceType: 'editorjs' },
    ]);

    await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '最小堆算法' }] }),
    );

    expect(rag.searchForChat).toHaveBeenCalled();
    expect(rag.listTodosForChat).not.toHaveBeenCalled();
    expect(sentSystem(fetchMock)).toContain('最小堆的根是最小值');
  });

  it('answers small talk without the knowledge-base miss line', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '你好' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag, tools } = makeChat();
    tools.choose.mockResolvedValue([]);

    await chat.complete(sessionPayload({ rag: true, messages: [{ role: 'user', content: '你好呀' }] }));

    expect(rag.searchForChat).not.toHaveBeenCalled();
    expect(rag.listTodosForChat).not.toHaveBeenCalled();
    expect(sentSystem(fetchMock)).not.toContain('以下不是知识库内容');
  });

  it('answers a personal task from the todo list', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '你有一项待办' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag, tools } = makeChat();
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
    const sent = sentSystem(fetchMock);
    expect(sent).toContain('只根据下方「我的待办」回答');
    expect(sent).toContain('交报告');
    expect(sent).not.toContain('以下不是知识库内容');
  });

  it('drops weak hits without the knowledge-base miss line', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '一般说明' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag } = makeChat();
    rag.searchForChat.mockResolvedValue([
      { docId: '1', title: 'React源码学习', slug: 'react', chunkIndex: 0, content: '待办：Fiber详解', score: 0.2, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: 'Fiber 详情包含哪些' }] }),
    );

    expect(result.sources).toBeUndefined();
    const sent = sentSystem(fetchMock);
    expect(sent).not.toContain('以下不是知识库内容');
    expect(sent).not.toContain('待办：Fiber详解');
  });

  it('keeps web results when the library score is too low', async () => {
    process.env.AI_API_KEY = 'test-key';
    process.env.SEARXNG_URL = 'http://127.0.0.1:8888';
    const fetchMock = jest.fn().mockImplementation(async (url: string) => {
      if (String(url).includes('/search')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ title: '开放时间', url: 'https://example.com/hours', content: '今天 9 点开门' }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '按网上的时间' } }] }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag } = makeChat();
    rag.searchForChat.mockResolvedValue([
      { docId: '1', title: '弱标题', slug: 'weak', chunkIndex: 0, content: '只有标题', score: 0.2, sourceType: 'editorjs' },
    ]);

    const result = await chat.complete(
      sessionPayload({ rag: true, messages: [{ role: 'user', content: '香港迪士尼的开放时间' }] }),
    );

    expect(result.sources).toBeUndefined();
    const chatCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/chat/completions'));
    const body = JSON.parse(String(chatCall?.[1].body)) as {
      messages: Array<{ content: string | unknown }>;
    };
    const sent = body.messages.map((item) => (typeof item.content === 'string' ? item.content : '')).join('\n');
    expect(sent).toContain('【网上结果】');
    expect(sent).toContain('[开放时间](https://example.com/hours)');
    expect(sent).not.toContain('以下不是知识库内容');
    expect(sent).not.toContain('只有标题');
  });

  it('reads todos and the library when both tools are chosen', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '先看任务再看制度' } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { chat, rag, tools } = makeChat();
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
    const sent = sentSystem(fetchMock);
    expect(sent).toContain('交报告');
    expect(sent).toContain('发票贴在后面');
  });

  it('maps upstream HTTP errors to AI_UPSTREAM_*', async () => {
    process.env.AI_API_KEY = 'test-key';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => 'rate limited',
    }) as unknown as typeof fetch;

    await expect(
      makeChat().chat.complete(
        sessionPayload({ messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({
      error: { status: 502, message: 'AI_UPSTREAM_429' },
    });
  });
});
