/**
 * 多维度检索评测：一次跑出「标注集 + 难例集」的全部指标，用于改动前后的 A/B。
 *
 * 与 rag-eval.ts 的分工：
 *   rag-eval.ts      —— 单组、快速、看分数分布（标定阈值用）
 *   rag-eval-deep.ts —— 多维度、输出对照表（决定要不要上线的依据）
 *
 * 用法：
 *   npx ts-node -T scripts/agents/rag-eval-deep.ts
 *   npx ts-node -T scripts/agents/rag-eval-deep.ts --topk=10
 *   # A/B：先跑一次存基线，重建索引后再跑，用 --baseline 打印差值
 *   npx ts-node -T scripts/agents/rag-eval-deep.ts --save=eval/deep-A.json
 *   npx ts-node -T scripts/agents/rag-eval-deep.ts --baseline=eval/deep-A.json
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { config as loadEnv } from 'dotenv';
import { Client } from 'pg';

loadEnv({ path: resolve(process.cwd(), '.env') });

type Case = {
  id: string;
  query: string;
  expectDocIds: string[];
  expectTexts: string[];
  note: string;
};

type Hit = { docId: string; title: string; content: string; score: number; version: number };

function arg(name: string): string | undefined {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : undefined;
}

function agentsDatabaseUrl(): string {
  const explicit = process.env.AGENTS_DATABASE_URL?.trim();
  if (explicit) return explicit;
  const base = process.env.DATABASE_URL?.trim() || 'postgres://nestjs:nestjs@127.0.0.1:5432/nestjs';
  try {
    const parsed = new URL(base);
    parsed.pathname = '/agents';
    return parsed.toString();
  } catch {
    return base.replace(/\/[^/?]+(\?|$)/, '/agents$1');
  }
}

async function embedOne(text: string): Promise<string> {
  const base = (process.env.AI_EMBEDDING_API_BASE ?? process.env.AI_API_BASE ?? '').replace(/\/+$/, '');
  const key = process.env.AI_EMBEDDING_API_KEY?.trim() || process.env.AI_API_KEY?.trim();
  const model = process.env.AI_EMBEDDING_MODEL?.trim() || 'text-embedding-3-small';
  const dim = Number(process.env.AI_EMBEDDING_DIM ?? 1536);
  if (!base || !key) throw new Error('缺少 embedding 配置');
  const res = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input: [text], dimensions: dim }),
  });
  if (!res.ok) throw new Error(`embedding ${res.status}`);
  const payload = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
  const vec = payload.data?.[0]?.embedding;
  if (!vec?.length) throw new Error('embedding 返回为空');
  return `[${vec.join(',')}]`;
}

async function search(
  client: Client,
  appCode: string,
  vector: string,
  topK: number,
  minVersion: number,
  viewerAccountId: string | null,
): Promise<Hit[]> {
  // 可见性条件与 agents 的检索一致：chunk 的 visibility 已按祖先链降级，
  // 对外可见的只有 public 与「自己写的」。不带上这个条件，评出来的就是越权视角。
  const rows = (await client.query(
    `SELECT doc_id AS "docId", title, content, embedding_version AS version,
            1 - (embedding <=> $1::vector) AS score
     FROM ag_rag_chunks
     WHERE app_code = $2 AND embedding_version >= $3
       AND ($5::text IS NULL OR visibility = 'public' OR author_id = $5::uuid)
     ORDER BY embedding <=> $1::vector
     LIMIT $4`,
    [vector, appCode, minVersion, topK, viewerAccountId],
  )) as { rows: Hit[] };
  return rows.rows;
}

/** 这个检索者实际能检索到的文档集合（可达性判定用） */
async function visibleDocIds(
  client: Client,
  appCode: string,
  viewerAccountId: string | null,
): Promise<Set<string>> {
  const rows = (await client.query(
    `SELECT DISTINCT doc_id FROM ag_rag_chunks
     WHERE app_code = $1 AND ($2::text IS NULL OR visibility = 'public' OR author_id = $2::uuid)`,
    [appCode, viewerAccountId],
  )) as { rows: Array<{ doc_id: string }> };
  return new Set(rows.rows.map((row) => row.doc_id));
}

/** identifier（登录名/邮箱）→ accountId */
async function accountIdOf(client: Client, identifier: string): Promise<string | null> {
  const rows = (await client.query(
    'SELECT id FROM uc_accounts WHERE identifier = $1',
    [identifier],
  )) as { rows: Array<{ id: string }> };
  return rows.rows[0]?.id ?? null;
}

type Deep = {
  at: string;
  topK: number;
  minVersion: number;
  label: string;
  recall: Record<string, number>;
  mrr: number;
  textHit: number;
  /** 返回的 chunk 中含期望原文的比例（噪声比例的反面） */
  chunkPrecision: number;
  /** 期望片段首次出现的位置（越小越好） */
  snippetRank: { at1: number; at3: number; at5: number };
  hardHit: number;
  hardTotal: number;
  noAnswerMaxScore: number;
  avgScore: number;
  hardRows: Array<{ note: string; query: string; ok: boolean; top: string; score: number }>;
};

async function main() {
  const topK = Number(arg('topk') || 10);
  const minVersion = Number(arg('min-version') || 0);
  const label = arg('label') || `minVersion=${minVersion}`;
  const setPath = resolve(process.cwd(), arg('set') || 'eval/rag-eval-set.json');
  const hardPath = resolve(process.cwd(), arg('hard') || 'eval/rag-hard-set.json');

  const set = JSON.parse(readFileSync(setPath, 'utf8')) as { appCode: string; cases: Case[] };
  const hard = existsSync(hardPath)
    ? (JSON.parse(readFileSync(hardPath, 'utf8')) as { cases: Case[] })
    : { cases: [] };

  const client = new Client({ connectionString: agentsDatabaseUrl() });
  await client.connect();

  // 检索者视角：决定哪些内容「本来就该能搜到」
  const asWho = arg('as');
  let viewerAccountId: string | null = null;
  if (asWho) {
    const main = new Client({
      connectionString:
        process.env.DATABASE_URL?.trim() || 'postgres://nestjs:nestjs@127.0.0.1:5432/nestjs',
    });
    await main.connect();
    viewerAccountId = await accountIdOf(main, asWho);
    await main.end();
    if (!viewerAccountId) {
      throw new Error(`找不到账号 ${asWho}`);
    }
    console.log(`检索者视角：${asWho}（accountId=${viewerAccountId}）`);
  }

  const visible = await visibleDocIds(client, set.appCode, viewerAccountId);

  const vectors = new Map<string, string>();
  for (const item of [...set.cases, ...hard.cases]) {
    if (!vectors.has(item.query)) vectors.set(item.query, await embedOne(item.query));
  }

  let reachable = 0;
  let unreachable = 0;
  const recall = { at1: 0, at3: 0, at5: 0, at10: 0 };
  const snippet = { at1: 0, at3: 0, at5: 0 };
  let rr = 0;
  let textHit = 0;
  let relatedChunks = 0;
  let returned = 0;
  let scoreSum = 0;
  let scoreCount = 0;

  for (const item of set.cases) {
    // 标注的文档在检索者视角下不可达 → 这条用例对当前检索者没有意义，单独计数
    const canReach =
      !item.expectDocIds.length ||
      item.expectDocIds.some((id) => visible.has(id));
    if (canReach) reachable += 1;
    else unreachable += 1;
    const hits = await search(
      client, set.appCode, vectors.get(item.query)!, topK, minVersion, viewerAccountId,
    );
    returned += hits.length;
    for (const hit of hits) {
      scoreSum += Number(hit.score);
      scoreCount += 1;
    }
    const docs = hits.map((h) => h.docId);
    const rank = docs.findIndex((id) => item.expectDocIds.includes(id));
    if (!canReach) {
      continue;
    }
    if (rank >= 0) {
      rr += 1 / (rank + 1);
      if (rank < 1) recall.at1 += 1;
      if (rank < 3) recall.at3 += 1;
      if (rank < 5) recall.at5 += 1;
      if (rank < 10) recall.at10 += 1;
    }
    const blob = hits.map((h) => h.content).join('\n');
    if (item.expectTexts.some((t) => blob.includes(t))) textHit += 1;
    // 片段级：期望原文落在第几条，以及返回块里有多少块真的相关
    if (item.expectTexts.length) {
      const idx = hits.findIndex((h) => item.expectTexts.some((t) => h.content.includes(t)));
      if (idx >= 0) {
        if (idx < 1) snippet.at1 += 1;
        if (idx < 3) snippet.at3 += 1;
        if (idx < 5) snippet.at5 += 1;
      }
      for (const hit of hits) {
        if (item.expectTexts.some((t) => hit.content.includes(t))) relatedChunks += 1;
      }
    }
  }

  const total = reachable || 1;
  const hardRows: Deep['hardRows'] = [];
  let hardHit = 0;
  let hardTotal = 0;
  let noAnswerMax = 0;

  for (const item of hard.cases) {
    const hits = await search(
      client, set.appCode, vectors.get(item.query)!, topK, minVersion, viewerAccountId,
    );
    const docs = new Set(hits.map((h) => h.docId));
    const top = hits[0];
    if (!item.expectDocIds.length) {
      // 无答案题：最高分越低越好（说明不会硬答）
      const maxScore = top ? Number(top.score) : 0;
      noAnswerMax = Math.max(noAnswerMax, maxScore);
      hardRows.push({
        note: item.note,
        query: item.query,
        ok: maxScore < 0.6,
        top: top ? top.title : '(空)',
        score: maxScore,
      });
      continue;
    }
    hardTotal += 1;
    const ok = item.expectDocIds.some((id) => docs.has(id));
    if (ok) hardHit += 1;
    hardRows.push({
      note: item.note,
      query: item.query,
      ok,
      top: top ? top.title : '(空)',
      score: top ? Number(top.score) : 0,
    });
  }

  const result: Deep = {
    at: new Date().toISOString(),
    topK,
    minVersion,
    label,
    recall: {
      at1: recall.at1 / total,
      at3: recall.at3 / total,
      at5: recall.at5 / total,
      at10: recall.at10 / total,
    },
    mrr: rr / total,
    textHit: textHit / total,
    chunkPrecision: returned ? relatedChunks / returned : 0,
    snippetRank: {
      at1: snippet.at1 / total,
      at3: snippet.at3 / total,
      at5: snippet.at5 / total,
    },
    hardHit,
    hardTotal,
    noAnswerMaxScore: noAnswerMax,
    avgScore: scoreCount ? scoreSum / scoreCount : 0,
    hardRows,
  };

  await client.end();

  console.log(`\n===== ${label}（topK=${topK}, minVersion=${minVersion}）=====`);
  console.log(`标注集 ${set.cases.length} 条：可达 ${reachable} / 不可达 ${unreachable}（不可达=标注的文档对该检索者本来就不可见）`);
  console.log(`可达用例 ${total} 条：`);
  console.log(`  Recall@1   ${(result.recall.at1 * 100).toFixed(1)}%`);
  console.log(`  Recall@3   ${(result.recall.at3 * 100).toFixed(1)}%`);
  console.log(`  Recall@5   ${(result.recall.at5 * 100).toFixed(1)}%`);
  console.log(`  Recall@10  ${(result.recall.at10 * 100).toFixed(1)}%`);
  console.log(`  MRR        ${result.mrr.toFixed(3)}`);
  console.log(`  片段命中   ${(result.textHit * 100).toFixed(1)}%`);
  console.log(`  片段@1/@3/@5 ${(result.snippetRank.at1 * 100).toFixed(1)}% / ${(result.snippetRank.at3 * 100).toFixed(1)}% / ${(result.snippetRank.at5 * 100).toFixed(1)}%`);
  console.log(`  块精确率   ${(result.chunkPrecision * 100).toFixed(1)}%（返回块中含期望原文的比例）`);
  console.log(`  平均分     ${result.avgScore.toFixed(3)}`);
  if (hardTotal) {
    console.log(`难例集 ${hardTotal} 条：命中 ${hardHit}/${hardTotal}`);
  }
  if (hard.cases.some((c) => !c.expectDocIds.length)) {
    console.log(`无答案题最高分 ${result.noAnswerMaxScore.toFixed(3)}（<0.6 视为不硬答）`);
  }
  console.log('\n难例逐条：');
  for (const row of result.hardRows) {
    console.log(`  ${row.ok ? '✓' : '✗'} ${row.note.padEnd(16)}${row.query.slice(0, 20).padEnd(22)}${row.score.toFixed(3)}  ${row.top}`);
  }

  const save = arg('save');
  if (save) {
    writeFileSync(resolve(process.cwd(), save), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`\n已保存基线 → ${save}`);
  }

  const baseline = arg('baseline');
  if (baseline && existsSync(resolve(process.cwd(), baseline))) {
    const before = JSON.parse(readFileSync(resolve(process.cwd(), baseline), 'utf8')) as Deep;
    const delta = (now: number, old: number, unit = 'pp') =>
      `${((now - old) * 100).toFixed(1)}${unit}`;
    console.log(`\n===== 与基线对比（${before.label} → ${label}）=====`);
    console.log(`  Recall@1   ${(before.recall.at1 * 100).toFixed(1)}% → ${(result.recall.at1 * 100).toFixed(1)}%  (${delta(result.recall.at1, before.recall.at1)})`);
    console.log(`  Recall@3   ${(before.recall.at3 * 100).toFixed(1)}% → ${(result.recall.at3 * 100).toFixed(1)}%  (${delta(result.recall.at3, before.recall.at3)})`);
    console.log(`  Recall@5   ${(before.recall.at5 * 100).toFixed(1)}% → ${(result.recall.at5 * 100).toFixed(1)}%  (${delta(result.recall.at5, before.recall.at5)})`);
    console.log(`  Recall@10  ${(before.recall.at10 * 100).toFixed(1)}% → ${(result.recall.at10 * 100).toFixed(1)}%  (${delta(result.recall.at10, before.recall.at10)})`);
    console.log(`  MRR        ${before.mrr.toFixed(3)} → ${result.mrr.toFixed(3)}  (${(result.mrr - before.mrr).toFixed(3)})`);
    console.log(`  片段命中   ${(before.textHit * 100).toFixed(1)}% → ${(result.textHit * 100).toFixed(1)}%  (${delta(result.textHit, before.textHit)})`);
    console.log(`  片段@1     ${(before.snippetRank.at1 * 100).toFixed(1)}% → ${(result.snippetRank.at1 * 100).toFixed(1)}%  (${delta(result.snippetRank.at1, before.snippetRank.at1)})`);
    console.log(`  片段@3     ${(before.snippetRank.at3 * 100).toFixed(1)}% → ${(result.snippetRank.at3 * 100).toFixed(1)}%  (${delta(result.snippetRank.at3, before.snippetRank.at3)})`);
    console.log(`  块精确率   ${(before.chunkPrecision * 100).toFixed(1)}% → ${(result.chunkPrecision * 100).toFixed(1)}%  (${delta(result.chunkPrecision, before.chunkPrecision)})`);
    console.log(`  难例命中   ${before.hardHit}/${before.hardTotal} → ${result.hardHit}/${result.hardTotal}`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
