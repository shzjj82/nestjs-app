/**
 * RAG 检索评测：拿标注集回放，算 Recall@K / MRR，并对比不同参数组合。
 *
 * 这个脚本同时是**实验台**：同一份标注集，可以用不同参数各跑一遍，
 * 直接看出「哪一步改动到底提升了多少」，而不是靠感觉。
 *
 * 用法：
 *   npx ts-node -T scripts/agents/rag-eval.ts [--set=eval/rag-eval-set.json]
 *   # 对比实验：把「基线」和「候选配置」各跑一遍
 *   npx ts-node -T scripts/agents/rag-eval.ts --compare
 *   # 只看某条查询命中的分数分布（用来标定阈值）
 *   npx ts-node -T scripts/agents/rag-eval.ts --scores
 *
 * 可对比的配置（通过环境变量控制，脚本会逐组跑）：
 *   RAG_MIN_SCORE          分数下限（不设 = 不过滤）
 *   RAG_RECALL_FACTOR      召回放大倍数（配 minScore 用）
 *   RAG_MIN_VERSION        只认 >= 该版本的向量
 *   PGVECTOR_EF_SEARCH     HNSW 候选数
 *   PGVECTOR_ITERATIVE_SCAN  off / relaxed_order / strict_order
 *   PGVECTOR_SELECTIVITY   模拟可见性过滤的选择性（0~100，100 = 全可见）
 *
 * 说明：
 *   - 评测**不含权限过滤**（评测关注内容召回，不是权限）；
 *     选择性用哈希模拟，模拟的是「过滤后只剩 X%」这种 pgvector 典型塌陷场景。
 *   - 检索 SQL 与 apps/agents/src/modules/rag/rag.service.ts 的 search() 保持一致。
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { config as loadEnv } from 'dotenv';
import { Client } from 'pg';

// 脚本自加载项目根 .env，直接跑就能用
loadEnv({ path: resolve(process.cwd(), '.env') });

/** 向量库连接串：AGENTS_DATABASE_URL → DATABASE_URL 换库名。 */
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
  cases: EvalCase[];
};

type Hit = {
  docId: string;
  title: string;
  content: string;
  score: number;
  version: number;
};

type Variant = {
  label: string;
  minScore: number | null;
  recallFactor: number;
  minVersion: number;
  efSearch: number;
  iterativeScan: string;
  selectivity: number;
};

type Metrics = {
  label: string;
  cases: number;
  recallAt5: number;
  recallAt10: number;
  textHitRate: number;
  mrr: number;
  avgScore: number;
  scoreBuckets: string;
  avgLatencyMs: number;
};

function arg(name: string, fallback?: string): string | undefined {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1]! : fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

function num(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

async function embedOne(text: string): Promise<string> {
  const base = (process.env.AI_EMBEDDING_API_BASE ?? process.env.AI_API_BASE ?? '').replace(/\/+$/, '');
  const key = process.env.AI_EMBEDDING_API_KEY?.trim() || process.env.AI_API_KEY?.trim();
  const model = process.env.AI_EMBEDDING_MODEL?.trim() || 'text-embedding-3-small';
  const dim = num(process.env.AI_EMBEDDING_DIM, 1536);
  if (!base || !key) {
    throw new Error('缺少 embedding 配置（AI_EMBEDDING_API_BASE / AI_EMBEDDING_API_KEY）');
  }
  const res = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input: [text], dimensions: dim }),
  });
  if (!res.ok) {
    throw new Error(`embedding ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const payload = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
  const vec = payload.data?.[0]?.embedding;
  if (!vec?.length) {
    throw new Error('embedding 返回为空');
  }
  return `[${vec.join(',')}]`;
}

/** 与 rag.service.ts 的 search() 保持一致的检索 SQL（评测不含权限过滤） */
async function search(
  client: Client,
  appCode: string,
  vector: string,
  variant: Variant,
): Promise<Hit[]> {
  const topK = 6;
  const recallK =
    variant.minScore === null ? topK : Math.min(100, topK * variant.recallFactor);
  const params: unknown[] = [vector, appCode, recallK, variant.minVersion, variant.selectivity];
  let sql = `
    SELECT doc_id AS "docId", title, content, embedding_version AS version,
           1 - (embedding <=> $1::vector) AS score
    FROM ag_rag_chunks
    WHERE app_code = $2
      AND (visibility = 'public' OR (abs(hashtext(id::text)) % 100) < $5)
      AND embedding_version >= $4
    ORDER BY embedding <=> $1::vector
    LIMIT $3`;
  try {
    await client.query(`SET hnsw.ef_search = ${variant.efSearch}`);
  } catch {
    /* 老版本没有这个 GUC，忽略 */
  }
  try {
    await client.query(`SET hnsw.iterative_scan = '${variant.iterativeScan}'`);
  } catch {
    /* 0.7.x 没有 iterative_scan */
  }
  const rows = (await client.query(sql, params)) as { rows: Hit[] };
  let hits = rows.rows;
  const minScore = variant.minScore;
  if (minScore !== null) {
    hits = hits.filter((row) => Number(row.score) >= minScore).slice(0, topK);
  }
  return hits;
}

function buckets(scores: number[]): string {
  const edges = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
  const counts = new Array(edges.length + 1).fill(0);
  for (const raw of scores) {
    const score = Number(raw);
    let idx = edges.findIndex((edge) => score < edge);
    if (idx < 0) idx = edges.length;
    counts[idx] += 1;
  }
  const labels = [...edges.map((edge, i) => `<${edge}`), '>=0.8'];
  return labels.map((label, i) => `${label}:${counts[i]}`).join(' ');
}

async function runVariant(
  client: Client,
  set: EvalSet,
  variant: Variant,
  vectors: Map<string, string>,
): Promise<Metrics> {
  let recall5 = 0;
  let recall10 = 0;
  let textHit = 0;
  let rr = 0;
  let scoreSum = 0;
  let scoreCount = 0;
  const allScores: number[] = [];
  let latency = 0;

  for (const item of set.cases) {
    const vector = vectors.get(item.query);
    if (!vector) continue;
    const started = Date.now();
    const hits = await search(client, set.appCode, vector, variant);
    latency += Date.now() - started;
    for (const hit of hits) {
      scoreSum += Number(hit.score);
      scoreCount += 1;
      allScores.push(Number(hit.score));
    }
    const hitDocs = new Set(hits.map((hit) => hit.docId));
    if (hits.slice(0, 5).some((hit) => item.expectDocIds.includes(hit.docId))) {
      recall5 += 1;
    }
    if (hits.slice(0, 10).some((hit) => item.expectDocIds.includes(hit.docId))) {
      recall10 += 1;
    }
    const first = hits.findIndex((hit) => item.expectDocIds.includes(hit.docId));
    if (first >= 0) {
      rr += 1 / (first + 1);
    }
    const blob = hits.map((hit) => hit.content).join('\n');
    if (item.expectTexts.some((text) => blob.includes(text))) {
      textHit += 1;
    }
  }

  const total = set.cases.length || 1;
  allScores.sort((a, b) => a - b);
  const median = allScores.length ? allScores[allScores.length >> 1]! : 0;
  return {
    label: variant.label,
    cases: set.cases.length,
    recallAt5: recall5 / total,
    recallAt10: recall10 / total,
    textHitRate: textHit / total,
    mrr: rr / total,
    avgScore: scoreCount ? scoreSum / scoreCount : 0,
    scoreBuckets: `${buckets(allScores)} 中位数=${median.toFixed(3)}`,
    avgLatencyMs: latency / total,
  };
}

function printMetrics(m: Metrics) {
  console.log(`\n── ${m.label} ──`);
  console.log(`  Recall@5      ${(m.recallAt5 * 100).toFixed(1)}%`);
  console.log(`  Recall@10     ${(m.recallAt10 * 100).toFixed(1)}%`);
  console.log(`  答案片段命中  ${(m.textHitRate * 100).toFixed(1)}%`);
  console.log(`  MRR           ${m.mrr.toFixed(3)}`);
  console.log(`  平均分        ${m.avgScore.toFixed(3)}`);
  console.log(`  分数分布      ${m.scoreBuckets}`);
  console.log(`  平均耗时      ${m.avgLatencyMs.toFixed(1)}ms`);
}

async function main() {
  const setPath = resolve(process.cwd(), arg('set', 'eval/rag-eval-set.json')!);
  const set = JSON.parse(readFileSync(setPath, 'utf8')) as EvalSet;
  if (!set.cases?.length) {
    throw new Error(`${setPath} 里没有用例，先跑 build-rag-eval-set.ts`);
  }
  console.log(`评测集: ${setPath}（${set.cases.length} 条，生成于 ${set.generatedAt}）`);

  const client = new Client({ connectionString: agentsDatabaseUrl() });
  await client.connect();

  const vectors = new Map<string, string>();
  for (const item of set.cases) {
    if (!vectors.has(item.query)) {
      vectors.set(item.query, await embedOne(item.query));
    }
  }
  console.log(`已向量化 ${vectors.size} 条 query`);

  const base: Variant = {
    label: '基线（当前生产行为）',
    minScore: null,
    recallFactor: 4,
    minVersion: 0,
    efSearch: 40,
    iterativeScan: 'off',
    selectivity: 100,
  };

  const variants: Variant[] = [base];

  // 单组模式：--min-score=0.5 之类，用来标定阈值
  const minScoreArg = arg('min-score');
  if (minScoreArg !== undefined) {
    base.minScore = Number(minScoreArg);
    base.label = `minScore=${minScoreArg}（真实可见性，ef_search=100 + iterative_scan）`;
    base.efSearch = 100;
    base.iterativeScan = 'strict_order';
  }

  if (hasFlag('compare')) {
    variants.push({
      ...base,
      label: 'A: ef_search=100 + iterative_scan=strict_order',
      efSearch: 100,
      iterativeScan: 'strict_order',
    });
    variants.push({
      ...base,
      label: 'B: A + 模拟可见性 30%（过滤塌陷场景）',
      efSearch: 100,
      iterativeScan: 'strict_order',
      selectivity: 30,
    });
    variants.push({
      ...base,
      label: 'C: B + 分数下限 0.5（先放大召回再筛）',
      efSearch: 100,
      iterativeScan: 'strict_order',
      selectivity: 30,
      minScore: 0.5,
      recallFactor: 4,
    });
  }

  if (hasFlag('scores')) {
    const vector = vectors.get(set.cases[0]!.query)!;
    const hits = await search(client, set.appCode, vector, {
      ...base,
      efSearch: 100,
      iterativeScan: 'strict_order',
    });
    console.log('\n=== 单条查询的命中分数（用于标定阈值）===');
    for (const hit of hits) {
      console.log(`  ${Number(hit.score).toFixed(3)}  ${hit.title}  ${hit.content.slice(0, 60)}…`);
    }
  }

  for (const variant of variants) {
    printMetrics(await runVariant(client, set, variant, vectors));
  }

  await client.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
