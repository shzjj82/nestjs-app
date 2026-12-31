jest.mock('../../src/ai/agent-completions', () => ({
  streamAgentStep: jest.fn(),
}));

jest.mock('@nestjs/typeorm', () => ({
  InjectRepository: () => () => undefined,
  InjectDataSource: () => () => undefined,
  TypeOrmModule: { forFeature: () => ({}) },
}));

import { of } from 'rxjs';
import { streamAgentStep } from '../../src/ai/agent-completions';
import { parseChatInput } from '../../src/modules/chat/input';
import { citedSources } from '../../src/modules/chat/agent/citations';
import { replayAgentHistory } from '../../src/modules/chat/agent/history';
import { runAgentLoop, type AgentLoopResult } from '../../src/modules/chat/agent/loop';
import { AgentChatRunner, buildAgentSystemPrompt } from '../../src/modules/chat/agent/runner';
import { runAgentTool, sessionPayload } from '../../src/modules/chat/agent/tools';
import type { RagService } from '../../src/modules/rag/rag.service';

const step = streamAgentStep as jest.Mock;

function rag(): RagService {
  return {
    searchDocsForAgent: jest.fn().mockResolvedValue([
      {
        docId: '11111111-1111-1111-1111-111111111111',
        title: '发布步骤',
        slug: 'release',
        chunkIndex: 0,
        content: '先打包再部署',
        score: 0.8,
        sourceType: 'editorjs',
      },
    ]),
    wikiClient: jest.fn(),
    docExtrasForAgent: jest.fn().mockResolvedValue(''),
  } as unknown as RagService;
}

async function collect<T>(loop: AsyncGenerator<unknown, T>) {
  const events: unknown[] = [];
  while (true) {
    const next = await loop.next();
    if (next.done) {
      return { events, result: next.value };
    }
    events.push(next.value);
  }
}

describe('runAgentLoop', () => {
  beforeEach(() => {
    step.mockReset();
    process.env.AI_AGENT_MAX_STEPS = '4';
    delete process.env.AI_AGENT_ENABLED;
  });

  it('emits running then done step events, normalizes empty tool_call_id, and answers', async () => {
    step
      .mockImplementationOnce(async function* () {
        yield { reasoning: '先搜' };
        return {
          reasoning: '先搜',
          content: '',
          toolCalls: [
            {
              id: '',
              type: 'function',
              function: { name: 'search_articles', arguments: '{"query":"发布"}' },
            },
          ],
          finishReason: 'tool_calls',
          usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
        };
      })
      .mockImplementationOnce(async function* () {
        yield { content: '按（《发布步骤》，页面正文）先打包。' };
        return {
          reasoning: '',
          content: '按（《发布步骤》，页面正文）先打包。',
          toolCalls: [],
          finishReason: 'stop',
          usage: { promptTokens: 4, completionTokens: 3, totalTokens: 7 },
        };
      });

    const { events, result } = await collect<AgentLoopResult>(
      runAgentLoop({
        logger: { warn: jest.fn() } as never,
        rag: rag(),
        system: 'sys',
        history: [{ role: 'user', content: '怎么发布' }],
        payload: { _bizCode: 'wiki', _session: { accountId: 'a' } },
        question: '怎么发布',
        signal: new AbortController().signal,
      }),
    );

    const stepEvents = events
      .filter((item): item is { step: { id: string; status: string; label: string } } =>
        Boolean(item && typeof item === 'object' && 'step' in item),
      )
      .map((item) => item.step);
    expect(stepEvents).toHaveLength(2);
    expect(stepEvents[0]).toMatchObject({ id: 'call_0_0', status: 'running', label: '发布' });
    expect(stepEvents[1]).toMatchObject({ id: 'call_0_0', status: 'done', label: '发布' });

    expect(result.reply).toContain('发布步骤');
    expect(result.sources).toHaveLength(1);
    expect(result.timeline.map((item) => item.kind)).toEqual(['reasoning', 'step']);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const second = step.mock.calls[1][0] as Array<{
      role: string;
      reasoning_content?: string;
      tool_calls?: Array<{ id: string }>;
      tool_call_id?: string;
    }>;
    const assistantCall = second.find((item) => item.role === 'assistant');
    const toolMsg = second.find((item) => item.role === 'tool');
    expect(assistantCall?.reasoning_content).toBe('先搜');
    expect(assistantCall?.tool_calls?.[0]?.id).toBe('call_0_0');
    expect(toolMsg?.tool_call_id).toBe('call_0_0');
  });

  it('executes server tools then pauses on client tools in the same step', async () => {
    step.mockImplementationOnce(async function* () {
      yield { reasoning: '先查再新建' };
      yield { content: '我先检索现有资料，再准备新建文章。' };
      return {
        reasoning: '先查再新建',
        content: '我先检索现有资料，再准备新建文章。',
        toolCalls: [
          {
            id: 'call_srv',
            type: 'function',
            function: { name: 'search_articles', arguments: '{"query":"发布"}' },
          },
          {
            id: 'call_cli',
            type: 'function',
            function: { name: 'create_article', arguments: '{"title":"发布清单","markdown":"# 清单"}' },
          },
        ],
        finishReason: 'tool_calls',
        usage: { promptTokens: 10, completionTokens: 8, totalTokens: 18 },
      };
    });

    const { result } = await collect<AgentLoopResult>(
      runAgentLoop({
        logger: { warn: jest.fn() } as never,
        rag: rag(),
        system: 'sys',
        history: [{ role: 'user', content: '帮我新建发布清单' }],
        payload: { _bizCode: 'wiki', _session: { accountId: 'a' } },
        question: '帮我新建发布清单',
        signal: new AbortController().signal,
        clientTools: [
          {
            name: 'create_article',
            description: '新建文章',
            parameters: { type: 'object', properties: { markdown: { type: 'string' } }, required: ['markdown'] },
          },
        ],
      }),
    );

    expect(result.reply).toBe('');
    expect(result.pendingCalls).toEqual([
      {
        id: 'call_cli',
        name: 'create_article',
        arguments: { title: '发布清单', markdown: '# 清单' },
      },
    ]);
    expect(result.usedSteps).toBe(1);
    expect(result.steps).toEqual([
      expect.objectContaining({ id: 'call_srv', tool: 'search_articles', status: 'done' }),
    ]);
    expect(result.timeline.map((item) => item.kind)).toEqual(['reasoning', 'note', 'step']);
    expect(result.trace.pending?.calls).toHaveLength(1);
    // replay should include assistant + server tool result, waiting for client tool result
    expect(result.trace.messages).toHaveLength(2);
  });

  it('turns a refused finish into a short refusal', async () => {
    step.mockImplementationOnce(async function* () {
      yield { content: '不该留下' };
      return {
        reasoning: 'x',
        content: '不该留下',
        toolCalls: [],
        finishReason: 'content_filter',
        usage: null,
      };
    });
    const { result } = await collect<AgentLoopResult>(
      runAgentLoop({
        logger: { warn: jest.fn() } as never,
        rag: rag(),
        system: 'sys',
        history: [{ role: 'user', content: 'hi' }],
        payload: {},
        question: 'hi',
        signal: new AbortController().signal,
      }),
    );
    expect(result.reply).toContain('内容审核');
    expect(result.reply).not.toContain('不该留下');
  });

  it('asks the model to finish without tools on the last step', async () => {
    process.env.AI_AGENT_MAX_STEPS = '1';
    step.mockImplementationOnce(async function* (_messages: unknown, options: { toolChoice: string }) {
      expect(options.toolChoice).toBe('none');
      yield { content: '根据已有资料，先打包。' };
      return {
        reasoning: '',
        content: '根据已有资料，先打包。',
        toolCalls: [],
        finishReason: 'stop',
        usage: null,
      };
    });
    const { result } = await collect<AgentLoopResult>(
      runAgentLoop({
        logger: { warn: jest.fn() } as never,
        rag: rag(),
        system: 'sys',
        history: [{ role: 'user', content: '怎么发布' }],
        payload: {},
        question: '怎么发布',
        signal: new AbortController().signal,
      }),
    );
    expect(result.reply).toContain('先打包');
  });

  it('stops when the caller aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      collect(
        runAgentLoop({
          logger: { warn: jest.fn() } as never,
          rag: rag(),
          system: 'sys',
          history: [{ role: 'user', content: 'hi' }],
          payload: {},
          question: 'hi',
          signal: controller.signal,
        }),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('AgentChatRunner pause and resume', () => {
  beforeEach(() => {
    step.mockReset();
    process.env.AI_AGENT_MAX_STEPS = '4';
    delete process.env.AI_AGENT_ENABLED;
  });

  it('pauses on client tool call, persists trace, then resumes with toolResults', async () => {
    const savedRows: Array<{
      id: string;
      role: 'user' | 'assistant';
      content: string;
      attachments: null;
      sources: unknown;
      trace: unknown;
    }> = [];
    const wiki = {
      connect: jest.fn().mockResolvedValue(undefined),
      send: jest.fn().mockReturnValue(of({ ok: true })),
    };
    const conversations = {
      requireActor: jest.fn().mockReturnValue({ bizCode: 'wiki', userId: 'u1', accountId: 'acc1' }),
      resolveForChat: jest.fn().mockResolvedValue({ id: 'conv-1' }),
      loadAgentRows: jest.fn().mockImplementation(async () => [...savedRows]),
      startTurn: jest.fn().mockImplementation(async ({ userContent }: { userContent: string }) => {
        savedRows.push({ id: 'm-u1', role: 'user', content: userContent, attachments: null, sources: null, trace: null });
        savedRows.push({ id: 'm-a1', role: 'assistant', content: '', attachments: null, sources: null, trace: null });
        return { userMessageId: 'm-u1', assistantMessageId: 'm-a1' };
      }),
      finishAssistant: jest.fn().mockImplementation(async (id: string, content: string, sources: unknown, trace: unknown) => {
        const row = savedRows.find((item) => item.id === id);
        if (row) {
          row.content = content;
          row.sources = sources;
          row.trace = trace;
        }
      }),
      resetLastAssistant: jest.fn(),
    };
    const prompts = {
      text: jest.fn().mockResolvedValue(
        '你是 wiki 知识库助手。\n只能使用 search_articles、list_articles、read_article 这三个只读工具。\n不要新建或修改文章。用户要求改文章时，说明现在只能查阅，并给出修改建议。',
      ),
    };
    const runner = new AgentChatRunner(rag(), conversations as never, prompts as never, wiki as never);
    const clientTools = [
      {
        name: 'create_article',
        description: '新建文章',
        parameters: { type: 'object', properties: { markdown: { type: 'string' } }, required: ['markdown'] },
      },
    ];

    // Round 1: model calls client tool -> pause
    step.mockImplementationOnce(async function* (messages: Array<{ role: string; content: string }>) {
      expect(messages[0]?.content).not.toContain('不要新建或修改文章');
      expect(messages[0]?.content).toContain('客户端提供的工具');
      return {
        reasoning: '准备新建',
        content: '正在为你新建文章。',
        toolCalls: [
          {
            id: 'call_create_1',
            type: 'function',
            function: { name: 'create_article', arguments: '{"title":"周报","markdown":"# 周报"}' },
          },
        ],
        finishReason: 'tool_calls',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      };
    });

    const pauseEvents: unknown[] = [];
    for await (const ev of runner.stream(
      {
        mode: 'deep',
        sync: false,
        messages: [{ role: 'user', content: '新建一篇周报' }],
        clientTools,
      },
      { _bizCode: 'wiki', _session: { userId: 'u1', accountId: 'acc1' } },
    )) {
      pauseEvents.push(ev);
    }

    const pauseFinal = pauseEvents[pauseEvents.length - 1] as {
      reply: string;
      toolCalls?: Array<{ id: string; name: string }>;
      timeline?: Array<{ kind: string }>;
    };
    expect(pauseFinal.reply).toBe('');
    expect(pauseFinal.toolCalls).toEqual([
      { id: 'call_create_1', name: 'create_article', arguments: { title: '周报', markdown: '# 周报' } },
    ]);
    expect(pauseFinal.timeline?.map((item) => item.kind)).toEqual(['reasoning', 'note']);

    // Mismatched toolResult id should fail with 400
    await expect(
      (async () => {
        for await (const _ of runner.stream(
          {
            mode: 'deep',
            sync: false,
            conversationId: 'conv-1',
            messages: [],
            clientTools,
            toolResults: [{ id: 'wrong_id', content: 'ok', status: 'done' }],
          },
          { _bizCode: 'wiki', _session: { userId: 'u1', accountId: 'acc1' } },
        )) {
          // consume
        }
      })(),
    ).rejects.toBeDefined();

    // Round 2: resume with matching toolResult -> final answer
    step.mockImplementationOnce(async function* (messages: Array<{ role: string; tool_call_id?: string; content: string }>) {
      const toolMsg = messages.find((item) => item.role === 'tool');
      expect(toolMsg).toEqual({
        role: 'tool',
        tool_call_id: 'call_create_1',
        content: '{"id":"22222222-2222-2222-2222-222222222222","title":"周报"}',
      });
      yield { content: '已经帮你新建了《周报》。' };
      return {
        reasoning: '完成',
        content: '已经帮你新建了《周报》。',
        toolCalls: [],
        finishReason: 'stop',
        usage: { promptTokens: 20, completionTokens: 6, totalTokens: 26 },
      };
    });

    const resumeEvents: unknown[] = [];
    for await (const ev of runner.stream(
      {
        mode: 'deep',
        sync: false,
        conversationId: 'conv-1',
        messages: [],
        clientTools,
        toolResults: [
          {
            id: 'call_create_1',
            content: '{"id":"22222222-2222-2222-2222-222222222222","title":"周报"}',
            status: 'done',
            label: '周报',
            pageId: '22222222-2222-2222-2222-222222222222',
          },
        ],
      },
      { _bizCode: 'wiki', _session: { userId: 'u1', accountId: 'acc1' } },
    )) {
      resumeEvents.push(ev);
    }

    const resumeFinal = resumeEvents[resumeEvents.length - 1] as {
      reply: string;
      timeline?: Array<{ kind: string; step?: { id: string; pageId?: string; status: string } }>;
    };
    expect(resumeFinal.reply).toBe('已经帮你新建了《周报》。');
    expect(resumeFinal.timeline?.map((item) => item.kind)).toEqual([
      'reasoning',
      'note',
      'step',
      'reasoning',
    ]);
    expect(resumeFinal.timeline?.[2]?.step).toMatchObject({
      id: 'call_create_1',
      status: 'done',
      pageId: '22222222-2222-2222-2222-222222222222',
    });
    // Ensure segmented usage dedupeKeys are distinct between pause and resume
    const usageCalls = wiki.send.mock.calls.map((call) => call[1].dedupeKey);
    expect(usageCalls).toEqual(['chat:m-a1', 'chat:m-a1:s1']);
  });
});

describe('agent history, prompt, input and citations', () => {
  it('replays saved tool messages, patches dangling calls after cancellation, and skips replaced answer', () => {
    const rows = [
      {
        id: 'u1',
        role: 'user',
        content: '怎么发布',
        attachments: null,
        trace: null,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: '旧回答',
        attachments: null,
        trace: {
          reasoning: '想',
          steps: [],
          messages: [
            {
              role: 'assistant',
              content: '',
              reasoning_content: '想',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_articles', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: '片段' },
          ],
        },
      },
      {
        id: 'u2',
        role: 'user',
        content: '帮我新建文章',
        attachments: null,
        trace: null,
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        attachments: null,
        trace: {
          reasoning: '想新建',
          steps: [],
          messages: [
            {
              role: 'assistant',
              content: '',
              reasoning_content: '想新建',
              tool_calls: [{ id: 'c_pending', type: 'function', function: { name: 'create_article', arguments: '{}' } }],
            },
          ],
          pending: { calls: [{ id: 'c_pending', name: 'create_article', arguments: {} }], usedSteps: 1, durationMs: 100 },
        },
      },
    ] as never;

    const replayed = replayAgentHistory(rows, {});
    expect(replayed.map((item) => item.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(replayed[6]).toEqual({
      role: 'tool',
      tool_call_id: 'c_pending',
      content: '用户已取消这次操作。',
    });

    const skipped = replayAgentHistory([rows[0], rows[1]] as never, { skipAssistantId: 'a1' });
    expect(skipped).toEqual([{ role: 'user', content: '怎么发布' }]);
  });

  it('parses clientTools (ignoring server collisions) and toolResults resume payloads', () => {
    const parsed = parseChatInput({
      mode: 'deep',
      reasoningEffort: 'max',
      messages: [{ role: 'user', content: '新建' }],
      clientTools: [
        { name: 'search_articles', description: 'dup server', parameters: { type: 'object' } },
        { name: 'create_article', description: 'create', parameters: { type: 'object', properties: {} } },
        { name: 'create_article', description: 'dup client', parameters: { type: 'object' } },
      ],
    });
    expect(parsed.reasoningEffort).toBe('max');
    expect(parsed.clientTools).toHaveLength(1);
    expect(parsed.clientTools?.[0]?.name).toBe('create_article');

    const resumed = parseChatInput({
      mode: 'deep',
      conversationId: 'conv-1',
      messages: [],
      toolResults: [{ id: 'call_1', content: 'ok', status: 'done', label: '周报' }],
    });
    expect(resumed.toolResults).toEqual([{ id: 'call_1', content: 'ok', status: 'done', label: '周报' }]);

    expect(() =>
      parseChatInput({
        mode: 'deep',
        messages: [],
        toolResults: [{ id: 'call_1', content: 'ok', status: 'done' }],
      }),
    ).toThrow();
  });

  it('updates system prompt only when clientTools are supplied', () => {
    const base = '只能使用 search_articles、list_articles、read_article 这三个只读工具。\n不要新建或修改文章。用户要求改文章时，说明现在只能查阅，并给出修改建议。';
    expect(buildAgentSystemPrompt(base, [])).toBe(base);
    const withTools = buildAgentSystemPrompt(base, [
      { name: 'create_article', description: 'new', parameters: { type: 'object' } },
    ]);
    expect(withTools).not.toContain('不要新建或修改文章');
    expect(withTools).toContain('用户拒绝的操作不要重试');
  });

  it('keeps only sources named in the reply', () => {
    const sources = [
      {
        docId: '1',
        title: '发布步骤',
        slug: '',
        chunkIndex: 0,
        content: '',
        score: 1,
        sourceType: 'editorjs',
      },
      {
        docId: '2',
        title: '别的文章',
        slug: '',
        chunkIndex: 0,
        content: '',
        score: 1,
        sourceType: 'editorjs',
      },
    ];
    expect(citedSources('见（《发布步骤》，页面正文）', sources).map((item) => item.docId)).toEqual(['1']);
  });

  it('forwards session identity, bizCode, and optional appCode to wiki', () => {
    expect(
      sessionPayload({
        _session: { accountId: 'acc' },
        _bizCode: 'wiki',
        _wikiPrivileged: true,
        id: 'nope',
      }),
    ).toEqual({ _session: { accountId: 'acc' }, _bizCode: 'wiki' });

    expect(
      sessionPayload({
        _session: { accountId: 'acc' },
        _bizCode: 'wiki',
        _appCode: 'wiki-web',
      }),
    ).toEqual({ _session: { accountId: 'acc' }, _bizCode: 'wiki', _appCode: 'wiki-web' });
  });
});

describe('MCP read tools', () => {
  it('rejects web tools and forged article ids', async () => {
    const ctx = {
      payload: { _bizCode: 'wiki', _session: { accountId: 'acc' }, _wikiPrivileged: true },
      question: '',
      sources: [],
      cache: new Map<string, string>(),
    };
    const deps = { rag: rag(), logger: { warn: jest.fn() } as never };
    await expect(runAgentTool(deps, ctx, 'web_search', '{"query":"x"}')).resolves.toMatchObject({
      ok: false,
    });
    await expect(runAgentTool(deps, ctx, 'read_article', '{"id":"../secret"}')).resolves.toMatchObject({
      ok: false,
    });
  });

  it('caches listDocs across read_article calls and returns markdown + pageId', async () => {
    const docId1 = '11111111-1111-1111-1111-111111111111';
    const docId2 = '22222222-2222-2222-2222-222222222222';
    const wiki = {
      send: jest.fn().mockImplementation((pattern: string, payload: { id?: string }) => {
        if (pattern === 'wiki.post.findAll') {
          return of({ posts: [{ id: docId1, title: '主文档', parentId: null }] });
        }
        return of({
          post: {
            id: payload.id,
            title: payload.id === docId1 ? '主文档' : '子文档',
            slug: 'doc',
            summary: '',
            body: {
              blocks: [
                { type: 'header', data: { level: 2, text: '发布流程' } },
                { type: 'todo', data: { items: [{ text: '打 tag', status: 'done' }] } },
              ],
            },
          },
          ancestors: [],
        });
      }),
    };
    const service = {
      ...rag(),
      wikiClient: () => wiki,
      docExtrasForAgent: jest.fn().mockResolvedValue(''),
    } as unknown as RagService;
    const ctx = {
      payload: { _bizCode: 'wiki', _session: { accountId: 'acc' } },
      question: '',
      sources: [],
      cache: new Map<string, string>(),
    };

    const first = await runAgentTool(
      { rag: service, logger: { warn: jest.fn() } as never },
      ctx,
      'read_article',
      JSON.stringify({ id: docId1 }),
    );
    const second = await runAgentTool(
      { rag: service, logger: { warn: jest.fn() } as never },
      ctx,
      'read_article',
      JSON.stringify({ id: docId2 }),
    );

    expect(first.ok).toBe(true);
    expect(first.pageId).toBe(docId1);
    expect(first.text).toContain('## 发布流程');
    expect(first.text).toContain('- [x] 打 tag');
    expect(second.ok).toBe(true);
    const listCalls = wiki.send.mock.calls.filter((call) => call[0] === 'wiki.post.findAll');
    expect(listCalls).toHaveLength(1);
  });

  it('returns a permission error when wiki hides the article', async () => {
    const wiki = {
      send: jest.fn().mockReturnValue(of({ post: null })),
    };
    const service = {
      ...rag(),
      wikiClient: () => wiki,
      docExtrasForAgent: jest.fn().mockResolvedValue(''),
    } as unknown as RagService;
    const outcome = await runAgentTool(
      { rag: service, logger: { warn: jest.fn() } as never },
      {
        payload: { _bizCode: 'wiki', _session: { accountId: 'acc' } },
        question: '',
        sources: [],
        cache: new Map(),
      },
      'read_article',
      '{"id":"11111111-1111-1111-1111-111111111111"}',
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('没有权限');
    expect(wiki.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: '11111111-1111-1111-1111-111111111111',
        _session: { accountId: 'acc' },
        _bizCode: 'wiki',
      }),
    );
    expect(wiki.send.mock.calls[0][1]).not.toHaveProperty('_wikiPrivileged');
  });
});
