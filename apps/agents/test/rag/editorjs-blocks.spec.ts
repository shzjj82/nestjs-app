import { chunkStructuredBlocks } from '../../src/modules/rag/text/chunk-structured';
import { editorJsBlocks } from '../../src/modules/rag/text/editorjs-blocks';

/**
 * 结构化切分的验收点：
 *   1. header.level 要能还原出标题路径（原来完全丢失）
 *   2. 嵌套列表要保留层级
 *   3. 表格与代码块不能被切开
 *   4. URL 不能进向量文本（只进 sourceKey）
 *   5. 每个 chunk 要带上 blockId，能锚回具体块
 */
describe('editorJsBlocks', () => {
  const body = {
    blocks: [
      { id: 'b1', type: 'header', data: { text: '第三章 薪酬', level: 1 } },
      { id: 'b2', type: 'header', data: { text: '3.2 离职结算', level: 2 } },
      { id: 'b3', type: 'paragraph', data: { text: '离职员工年假按已休天数折算。' } },
      {
        id: 'b4',
        type: 'list',
        data: {
          style: 'unordered',
          items: [
            { content: '年假折算', items: [{ content: '已休 5 天 → 折 8 天' }] },
          ],
        },
      },
      {
        id: 'b5',
        type: 'table',
        data: {
          content: [
            ['项目', '金额'],
            ['折算工资', '月工资 ÷ 21.75'],
          ],
        },
      },
      {
        id: 'b6',
        type: 'code',
        data: { code: 'def settle(days):\n    return days * 1.6', language: 'python' },
      },
      {
        id: 'b7',
        type: 'attaches',
        data: { title: '制度.pdf', file: { url: 'https://cdn.example/rule.pdf' } },
      },
      { id: 'b8', type: 'header', data: { text: '第四章 假期', level: 1 } },
      { id: 'b9', type: 'paragraph', data: { text: '年假申请提前三个工作日。' } },
    ],
  };

  it('用 header.level 还原标题路径', () => {
    const blocks = editorJsBlocks(body);
    const paragraph = blocks.find((item) => item.blockId === 'b3');
    expect(paragraph?.path).toEqual(['第三章 薪酬', '3.2 离职结算']);
  });

  it('遇到同级标题时，上层路径被替换', () => {
    const blocks = editorJsBlocks(body);
    const last = blocks.find((item) => item.blockId === 'b9');
    expect(last?.path).toEqual(['第四章 假期']);
  });

  it('嵌套列表保留层级', () => {
    const blocks = editorJsBlocks(body);
    const list = blocks.find((item) => item.blockId === 'b4');
    expect(list?.text).toContain('- 年假折算');
    expect(list?.text).toContain('  - 已休 5 天');
  });

  it('表格与代码块标记为原子，附件地址只进 sourceKey', () => {
    const blocks = editorJsBlocks(body);
    const table = blocks.find((item) => item.blockId === 'b5');
    const code = blocks.find((item) => item.blockId === 'b6');
    const file = blocks.find((item) => item.blockId === 'b7');
    expect(table?.atomic).toBe(true);
    expect(code?.atomic).toBe(true);
    expect(file?.text).not.toContain('https://');
    expect(file?.sourceKey).toContain('rule.pdf');
  });
});

describe('chunkStructuredBlocks', () => {
  const body = {
    blocks: [
      { id: 'b1', type: 'header', data: { text: '第三章 薪酬', level: 1 } },
      { id: 'b2', type: 'header', data: { text: '3.2 离职结算', level: 2 } },
      { id: 'b3', type: 'paragraph', data: { text: '离职员工年假按已休天数折算。' } },
      {
        id: 'b5',
        type: 'table',
        data: {
          content: [
            ['项目', '金额'],
            ['折算工资', '月工资 ÷ 21.75'],
          ],
        },
      },
      {
        id: 'b6',
        type: 'code',
        data: { code: 'def settle(days):\n    return days * 1.6', language: 'python' },
      },
    ],
  };

  it('表格与代码块各自成块，不被切开', () => {
    const chunks = chunkStructuredBlocks(editorJsBlocks(body));
    const table = chunks.find((item) => item.content.includes('折算工资'));
    const code = chunks.find((item) => item.content.includes('def settle'));
    expect(table?.content).toContain('折算工资');
    expect(code?.content).toContain('def settle(days):');
    // 代码块必须完整，不能只剩第一行
    expect(code?.content).toContain('return days * 1.6');
  });

  it('每个 chunk 都带标题路径与 blockId', () => {
    const chunks = chunkStructuredBlocks(editorJsBlocks(body));
    for (const chunk of chunks) {
      expect(chunk.path.length).toBeGreaterThan(0);
      expect(chunk.blockId).toBeTruthy();
    }
  });

  it('超过上限时截断并留下警告', () => {
    const spy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const long = {
      blocks: Array.from({ length: 30 }, (_, index) => ({
        id: `x${index}`,
        type: 'paragraph' as const,
        data: { text: `第 ${index} 段内容，` + '内容'.repeat(60) },
      })),
    };
    const chunks = chunkStructuredBlocks(editorJsBlocks(long), { maxChunks: 5 });
    expect(chunks.length).toBeLessThanOrEqual(5);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
