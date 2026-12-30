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
import { citedSources } from '../../src/modules/chat/agent/citations';
import { replayAgentHistory } from '../../src/modules/chat/agent/history';
import { runAgentLoop } from '../../src/modules/chat/agent/loop';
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

async function collect(loop: AsyncGenerator<unknown, { reply: string; steps: unknown[]; sources: unknown[] }>) {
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
  });

  it('runs a tool, then answers from the tool result', async () => {
    step
      .mockImplementationOnce(async function* () {
        yield { reasoning: '先搜' };
        return {
          reasoning: '先搜',
          content: '',
          toolCalls: [
            {
              id: 'call_1',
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

    const { events, result } = await collect(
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

    expect(events).toEqual(
      expect.arrayContaining([
        { reasoning: '先搜' },
        expect.objectContaining({ step: expect.objectContaining({ tool: 'search_articles', status: 'done' }) }),
        { delta: '按（《发布步骤》，页面正文）先打包。' },
      ]),
    );
    expect(result.reply).toContain('发布步骤');
    expect(result.sources).toHaveLength(1);
    const second = step.mock.calls[1][0] as Array<{ role: string; reasoning_content?: string }>;
    expect(second.some((item) => item.role === 'assistant' && item.reasoning_content === '先搜')).toBe(true);
    expect(second.some((item) => item.role === 'tool')).toBe(true);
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
    const { result } = await collect(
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
    const { result } = await collect(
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

describe('agent history and citations', () => {
  it('replays saved tool messages and skips the replaced answer', () => {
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
    ] as never;
    const replayed = replayAgentHistory(rows, {});
    expect(replayed.map((item) => item.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    const skipped = replayAgentHistory(rows, { skipAssistantId: 'a1' });
    expect(skipped).toEqual([{ role: 'user', content: '怎么发布' }]);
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

  it('forwards only session identity to wiki', () => {
    expect(
      sessionPayload({
        _session: { accountId: 'acc' },
        _bizCode: 'wiki',
        _wikiPrivileged: true,
        id: 'nope',
      }),
    ).toEqual({ _session: { accountId: 'acc' }, _bizCode: 'wiki' });
  });
});

describe('MCP read tools', () => {
  it('rejects web tools and forged article ids', async () => {
    const ctx = {
      payload: { _bizCode: 'wiki', _session: { accountId: 'acc' }, _wikiPrivileged: true },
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
