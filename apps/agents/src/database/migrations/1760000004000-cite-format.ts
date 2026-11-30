import type { MigrationInterface, QueryRunner } from 'typeorm';
import { completeParentheticalCitations } from '@app/common';

const PROMPTS: Array<[string, string]> = [
  [
    'chat.rag.grounded',
    '本次知识库检索已命中。只根据下方参考资料回答。引用知识库时，原样写入该条资料的「引用格式」，结构只有（《文档标题》，类型）。类型与该条「类型」一致，取页面正文、图片、待办、Word、Excel、PDF、文本之一。不要用通用知识补充资料里没有的细节。待办、日期、负责人和项目事实若资料未列出，直接说没有，不要编造。',
  ],
  [
    'chat.rag.grounded-outside',
    '本次知识库检索已命中。知识库里的事实只根据下方参考资料回答。引用知识库时，原样写入该条资料的「引用格式」，结构只有（《文档标题》，类型）。类型与该条「类型」一致，取页面正文、图片、待办、Word、Excel、PDF、文本之一。用户在问网上、业界或通用定义：先写资料中的定义，再另起一段用通用知识回答，并标明「以下不是知识库内容」。不要说自己联网搜索过，也不要把后一段写成知识库内容。待办、日期、负责人和项目里有没有这件事，仍然只能说资料不足，不要用通用知识编造。',
  ],
  [
    'chat.web',
    '下方「网上结果」是本次联网检索到、并且页面仍然可以打开的网页摘要。转述网上内容时只能依据这些摘要。每条链接都写成 Markdown：[标题](https://地址)。不要写成《标题》后面再跟一串网址，也不要单独写出 https:// 地址。知识库出处原样写入该条资料的「引用格式」，结构只有（《文档标题》，类型）。网上链接不要用书名号包地址。不要编造没有给出的网址，不要引用 404 或已不存在的页面，也不要说自己没有联网。网上结果不是知识库内容。「参考资料」仍只表示知识库。待办、日期、负责人和项目里有没有这件事，仍然只能依据知识库，不要用网上结果编造。',
  ],
];

/** 已入库的提示词不会随种子更新。这里改写成规定的引用结构，并补一次历史括号。 */
export class CiteFormat1760000004000 implements MigrationInterface {
  name = 'CiteFormat1760000004000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const [code, body] of PROMPTS) {
      await queryRunner.query(`UPDATE ag_prompts SET body = $2, updated_at = now() WHERE code = $1`, [
        code,
        body,
      ]);
    }
    const rows = (await queryRunner.query(
      `
      SELECT id, content, sources
      FROM ag_messages
      WHERE role = 'assistant'
        AND content LIKE '%《%'
        AND (content LIKE '%（《%' OR content LIKE '%(《%')
        AND sources IS NOT NULL
      `,
    )) as Array<{ id: string; content: string; sources: unknown }>;
    for (const row of rows) {
      const next = completeParentheticalCitations(row.content, parseSources(row.sources));
      if (next === row.content) {
        continue;
      }
      await queryRunner.query(`UPDATE ag_messages SET content = $1 WHERE id = $2`, [next, row.id]);
    }
  }

  async down(): Promise<void> {
    // 提示词和已补上的类型无法还原成原来的句子。
  }
}

function parseSources(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return [];
  }
}
