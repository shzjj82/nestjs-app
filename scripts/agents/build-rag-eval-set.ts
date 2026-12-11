/**
 * 生成 RAG 检索评测集（标注集）。
 *
 * 为什么要它：
 *   「检索准不准」目前只能靠感觉。没有标注集，任何一次改动都无法证明是变好
 *   还是变坏，也无法判断该不该回滚。主流做法是准备 50~100 条
 *   「问题 → 应命中片段」的人工标注集，用 Recall@K / MRR 当发布门禁。
 *
 * 本脚本做的是**半自动**：用 LLM 依据文档原文生成问题与答案片段，
 * 生成结果必须人工校一遍再当成基准。人工校的成本远低于逐条手写。
 *
 * 用法：
 *   npx ts-node -T scripts/agents/build-rag-eval-set.ts [appCode] [--per-doc=3] [--out=eval/rag-eval-set.json]
 *
 * 环境变量：
 *   AI_API_BASE / AI_API_KEY / AI_MODEL   —— 对话模型（生成问题用）
 *   AI_EMBEDDING_*                        —— 不需要
 */
import { writeFileSync, mkdirSync } from 'fs';
import { dirname, resolve } from 'path';
import { config as loadEnv } from 'dotenv';
import { Client } from 'pg';

// 脚本自加载项目根 .env，直接跑就能用
loadEnv({ path: resolve(process.cwd(), '.env') });

/**
 * 文档库连接串。脚本不引项目内部模块，保持零依赖、任何环境都能跑。
 * 取值顺序：DOCS_DATABASE_URL → AGENTS_DATABASE_URL 同主机 → DATABASE_URL 换库名。
 */
function docsDatabaseUrl(): string {
  const explicit = process.env.DOCS_DATABASE_URL?.trim();
  if (explicit) return explicit;
  const base = process.env.DATABASE_URL?.trim() || 'postgres://nestjs:nestjs@127.0.0.1:5432/nestjs';
  try {
    const parsed = new URL(base);
    parsed.pathname = '/docs';
    return parsed.toString();
  } catch {
    return base.replace(/\/[^/?]+(\?|$)/, '/docs$1');
  }
}

type DocRow = {
  id: string;
  title: string;
  summary: string | null;
  body: unknown;
};

type EvalCase = {
  id: string;
  query: string;
  expectDocIds: string[];
  expectTexts: string[];
  note: string;
};

type EvalSet = {
  generatedAt: string;
  appCode: string;
  model: string;
  cases: EvalCase[];
};

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1]! : fallback;
}

/** 从 Editor.js body 里取纯文本，够生成问题就行 */
function plainText(body: unknown): string {
  const doc = (body ?? {}) as { blocks?: Array<{ type: string; data: Record<string, unknown> }> };
  const lines: string[] = [];
  for (const item of doc.blocks ?? []) {
    const data = item.data ?? {};
    if (item.type === 'header' || item.type === 'paragraph' || item.type === 'quote') {
      const text = String(data.text ?? '').replace(/<[^>]+>/g, '').trim();
      if (text) lines.push(text);
      continue;
    }
    if (item.type === 'list' || item.type === 'checklist') {
      const items = Array.isArray(data.items) ? data.items : [];
      for (const entry of items) {
        const text =
          typeof entry === 'string'
            ? entry
            : String((entry as { content?: unknown })?.content ?? '');
        const clean = text.replace(/<[^>]+>/g, '').trim();
        if (clean) lines.push(`- ${clean}`);
      }
      continue;
    }
    if (item.type === 'table') {
      const content = Array.isArray(data.content) ? data.content : [];
      for (const row of content) {
        if (!Array.isArray(row)) continue;
        const cells = row
          .map((cell) =>
            String(
              (cell && typeof cell === 'object' && 'content' in cell
                ? (cell as { content?: unknown }).content
                : cell) ?? '',
            )
              .replace(/<[^>]+>/g, '')
              .trim(),
          )
          .filter(Boolean);
        if (cells.length) lines.push(cells.join(' | '));
      }
    }
  }
  return lines.join('\n').trim();
}

async function chat(prompt: string): Promise<string> {
  const base = (process.env.AI_API_BASE ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const key = process.env.AI_API_KEY?.trim();
  const model = process.env.AI_MODEL?.trim() || 'gpt-4o-mini';
  if (!key) throw new Error('缺少 AI_API_KEY');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) {
    throw new Error(`chat ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return payload.choices?.[0]?.message?.content ?? '';
}

const PROMPT = `下面是知识库里的一篇文档。请基于文档内容，生成 {count} 个真实用户可能会问的问题。

要求：
1. 问题要自然、口语化，像真的在问人，不要出现"根据文档""本文"这类措辞；
2. 其中至少 1 个问题要用文档里的专有名词、编号或具体名称提问；
3. 每个问题给出答案所在的**原文连续片段**（必须是文档里一字不差的连续文字，20~60 字）；
4. 只输出 JSON，不要任何解释。

文档标题：{title}
文档摘要：{summary}

文档正文：
{body}

输出格式：
[{{"query": "问题1", "answerText": "原文片段1"}}, {{"query": "问题2", "answerText": "原文片段2"}}]`;

async function main() {
  const appCode = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'wiki';
  const perDoc = Number(arg('per-doc', '3'));
  const outPath = resolve(process.cwd(), arg('out', 'eval/rag-eval-set.json'));

  const client = new Client({ connectionString: docsDatabaseUrl() });
  await client.connect();
  const found = await client.query(
    `SELECT id, title, summary, body FROM doc_documents
     WHERE app_code = $1 ORDER BY updated_at DESC`,
    [appCode],
  );
  await client.end();

  const docs = found.rows as DocRow[];
  console.log(`app_code=${appCode} 文档 ${docs.length} 篇`);
  if (!docs.length) {
    throw new Error('没有文档，先建几篇再生成评测集');
  }

  const cases: EvalCase[] = [];
  let seq = 0;
  for (const doc of docs) {
    const body = plainText(doc.body);
    if (body.length < 40) {
      console.log(`  跳过《${doc.title}》：正文太短`);
      continue;
    }
    const prompt = PROMPT.replace('{count}', String(perDoc))
      .replace('{title}', doc.title)
      .replace('{summary}', doc.summary ?? '')
      .replace('{body}', body.slice(0, 6000));
    try {
      const raw = await chat(prompt);
      const jsonText = raw.match(/\[[\s\S]*\]/)?.[0];
      if (!jsonText) throw new Error('模型没返回 JSON');
      const parsed = JSON.parse(jsonText) as Array<{ query?: string; answerText?: string }>;
      for (const item of parsed) {
        const query = String(item.query ?? '').trim();
        const answerText = String(item.answerText ?? '').trim();
        if (!query || !answerText) continue;
        // 片段必须真的来自原文，否则标注无效
        if (!body.includes(answerText)) {
          console.log(`  丢弃不匹配的片段：${answerText.slice(0, 30)}…`);
          continue;
        }
        seq += 1;
        cases.push({
          id: `${appCode}-${seq}`,
          query,
          expectDocIds: [doc.id],
          expectTexts: [answerText],
          note: `《${doc.title}》`,
        });
      }
      console.log(`  《${doc.title}》 → ${cases.length} 条累计`);
    } catch (err) {
      console.warn(`  《${doc.title}》生成失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const set: EvalSet = {
    generatedAt: new Date().toISOString(),
    appCode,
    model: process.env.AI_MODEL?.trim() || 'gpt-4o-mini',
    cases,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(set, null, 2)}\n`);
  console.log(`\n已写入 ${outPath}，共 ${cases.length} 条`);
  console.log('⚠️  生成结果是半自动的，请人工校一遍再当基准（重点看答案片段是否贴题）。');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
