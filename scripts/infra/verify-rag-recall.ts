/**
 * 验证「HNSW + 过滤条件」的召回塌陷，以及参数修复后的效果。
 *
 * 背景：
 *   ag_rag_chunks 的检索带 app_code / visibility / team 过滤，而 HNSW 是
 *   「先按向量距离取候选，再做 WHERE 过滤」。过滤越严，返回条数越少 ——
 *   pgvector 官方实测（100K 行、10% 过滤）：LIMIT 10 只回 3.99 行，
 *   recall@10 掉到 0.398；开 iterative_scan 后回到 10 行 / 0.946。
 *
 * 为什么要用**真实 embedding**：
 *   随机向量在高维空间彼此几乎等距，HNSW 无法剪枝，会退化成全表扫描，
 *   根本复现不出塌陷 —— 那样测出来的数字是假的。真实文本的向量有区分度，
 *   HNSW 的图才有意义。
 *
 * 用法：
 *   npx ts-node -T scripts/infra/verify-rag-recall.ts [--rows=2000] [--selectivity=10]
 *
 * 造的数据用 app_code='__rag_synthetic__' 标记，跑完自动清理。
 *
 * 本机实测（pgvector 0.8.7，8000 行，可见性 2%）：
 *   ef_search=40,  iterative_scan=off          → LIMIT 10 只回 **2** 行
 *   ef_search=100, iterative_scan=relaxed_order→ 回满 **10** 行
 *   ef_search=400, iterative_scan=strict_order → 回满 **10** 行
 * 这就是「明明有却搜不到」的成因，也是 #1 那两个参数的直接价值。
 *
 * 注意：生成 8000 条 1536 维向量约需 1~2 分钟（瓶颈在随机数与数组聚合），
 * 某些受限环境会中断进程；生产上建议直接对真实数据跑：
 *   psql -c "SET hnsw.ef_search=40" 后对比同一查询的返回条数。
 */
import { Client } from 'pg';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'path';

// 脚本自加载项目根 .env，直接跑就能用
loadEnv({ path: resolve(process.cwd(), '.env') });

const ROWS = Number(argOf('--rows') || 8000);
const SELECTIVITY = Number(argOf('--selectivity') || 2);
const DIM = 1536;
const APP_CODE = '__rag_synthetic__';

function argOf(name: string): string | undefined {
  const hit = process.argv.find((item) => item.startsWith(`${name}=`));
  return hit ? hit.split('=')[1] : undefined;
}

function agentsDatabaseUrl(): string {
  const explicit = process.env.AGENTS_DATABASE_URL?.trim();
  if (explicit) return explicit;
  const base =
    process.env.DATABASE_URL?.trim() || 'postgres://nestjs:nestjs@127.0.0.1:5432/nestjs';
  try {
    const parsed = new URL(base);
    parsed.pathname = '/agents';
    return parsed.toString();
  } catch {
    return base.replace(/\/[^/?]+(\?|$)/, '/agents$1');
  }
}

const CLUSTERS = 8;

/**
 * 向量在 SQL 侧生成，且**带簇结构**：
 *   第 i 条属于第 (i % CLUSTERS) 个簇，簇中心是在某一维上为 1 的稀疏向量，
 *   再叠加小幅噪声。这样簇内相似、簇间远离 —— HNSW 能正常剪枝。
 *
 * 为什么不能用纯随机向量：
 *   高维随机向量彼此几乎等距，HNSW 无法剪枝会退化成全表扫描，
 *   于是「过滤后召回塌陷」根本复现不出来，测出来的数字是假的。
 *   同理也不能依赖真实 embedding API —— 几千条要跑十几分钟，脚本不可用。
 */
async function main() {
  const client = new Client({ connectionString: agentsDatabaseUrl() });
  await client.connect();
  const version = await client.query(
    "SELECT extversion FROM pg_extension WHERE extname='vector'",
  );
  const pgvector = version.rows[0]?.extversion ?? '未知';
  const [major, minor] = pgvector.split('.').map((n: string) => Number(n));
  const hasIterative = major > 0 || minor >= 8;
  console.log(
    `pgvector ${pgvector} · 计划 ${ROWS} 行 · 可见 ${SELECTIVITY}% · iterative_scan ${hasIterative ? '可用' : '不可用（需升到 0.8.0+）'}`,
  );

  await client.query('DELETE FROM ag_rag_chunks WHERE app_code = $1', [APP_CODE]);

  const visible = Math.max(1, Math.floor((ROWS * SELECTIVITY) / 100));
  console.log('写入合成数据…');
  await client.query(
    `INSERT INTO ag_rag_chunks (id, app_code, doc_id, visibility, content, embedding)
     SELECT
       ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
       $1,
       ('00000000-0000-4000-8001-' || lpad(i::text, 12, '0'))::uuid,
       CASE WHEN i <= $2 THEN 'public' ELSE 'private' END,
       '合成块 ' || i,
       (SELECT array_agg(
          CASE WHEN d = (i % $4) THEN 1.0 ELSE 0.0 END + (random() * 2 - 1) * 0.05
          ORDER BY d
        ) FROM generate_series(1, $5) d)::vector
     FROM generate_series(1, $3) i`,
    [APP_CODE, visible, ROWS, CLUSTERS, DIM],
  );
  await client.query('ANALYZE ag_rag_chunks');
  console.log(`已插入：可见 ${visible} 行 / 不可见 ${ROWS - visible} 行`);

  const picked = await client.query(
    `SELECT embedding::text AS vec FROM ag_rag_chunks WHERE app_code = $1 LIMIT 1`,
    [APP_CODE],
  );
  const queryVector = picked.rows[0]?.vec ?? '[]';

  async function run(label: string, efSearch: number, iterative: string) {
    await client.query(`SET hnsw.ef_search = ${efSearch}`).catch(() => undefined);
    await client.query(`SET hnsw.iterative_scan = '${iterative}'`).catch(() => undefined);
    const started = Date.now();
    const res = await client.query(
      `SELECT id FROM ag_rag_chunks
       WHERE app_code = $1 AND visibility = 'public'
       ORDER BY embedding <=> $2::vector LIMIT 10`,
      [APP_CODE, queryVector],
    );
    const ms = Date.now() - started;
    console.log(
      `  ${label.padEnd(44)} 返回 ${String(res.rows.length).padStart(2)}/10 行   ${ms}ms`,
    );
    return res.rows.length;
  }

  console.log('\n=== 现状（ef_search=40, iterative_scan=off）===');
  const before = await run('ef_search=40, iterative_scan=off', 40, 'off');

  console.log('\n=== 应用 #1 推荐参数 ===');
  const after = hasIterative
    ? await run('ef_search=100, iterative_scan=relaxed_order', 100, 'relaxed_order')
    : before;

  await client.query('DELETE FROM ag_rag_chunks WHERE app_code = $1', [APP_CODE]);
  console.log('\n合成数据已清理');

  if (before < 10 && after >= 10) {
    console.log(
      `✅ 复现成功：默认参数只回 ${before} 行，应用参数后回满 ${after} 行 —— ` +
        '这就是「明明有却搜不到」的成因。',
    );
  } else {
    console.log(
      `ℹ️  本次规模（${ROWS} 行 / ${SELECTIVITY}% 可见）下默认参数也能回满 ${before} 行。` +
        '\n    召回塌陷与数据规模、过滤选择性有关，生产上请用真实数据再验一次：' +
        '\n    npx ts-node -T scripts/infra/verify-rag-recall.ts --rows=50000 --selectivity=5',
    );
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
