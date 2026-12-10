/**
 * pgvector 检索参数调优：探测版本 + 量化 HNSW 召回 + 一键应用/回滚。
 *
 * 为什么需要它：
 *   ag_rag_chunks 的检索 SQL 带 app_code / visibility / team_id 三层过滤，
 *   而 HNSW 是「先按向量距离取候选，再做 WHERE 过滤」。过滤越严，实际返回
 *   越少 —— pgvector 官方实测：过滤 10% 时 LIMIT 10 只返回约 4 行、
 *   recall@10 掉到 0.398；过滤 1% 时只剩 0.39 行、recall 0.039。
 *   0.8.0 起有 hnsw.iterative_scan（迭代扫描）可以补回召回，0.7.x 没有。
 *
 * 本脚本做三件事：
 *   probe    打印扩展版本、当前 GUC 值，并用「自我召回」实测近似索引的召回率
 *   apply    应用推荐参数（ALTER ROLE，新连接生效）
 *   rollback 还原（ALTER ROLE … RESET）
 *
 * 注意：
 *   - ALTER ROLE 是**角色级默认**，对新建立的连接生效；改完要重启 agents
 *     （TypeORM 连接池会复用旧连接，不重启就吃不到新值）。
 *   - 需要 ALTER ROLE 权限（本地 nestjs 是 superuser；生产需 DBA 或角色成员）。
 *
 * 用法：
 *   npx ts-node -T scripts/infra/tune-pgvector.ts probe
 *   npx ts-node -T scripts/infra/tune-pgvector.ts apply
 *   npx ts-node -T scripts/infra/tune-pgvector.ts rollback
 */
import { Client } from 'pg';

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

const ROLE = process.env.PGVECTOR_ROLE?.trim() || 'nestjs';
const EF_SEARCH = Number(process.env.PGVECTOR_EF_SEARCH || 100);
const ITERATIVE_SCAN = process.env.PGVECTOR_ITERATIVE_SCAN?.trim() || 'strict_order';
const SAMPLE = Number(process.env.PGVECTOR_SAMPLE || 20);

/** 读扩展版本与当前 GUC */
async function probeSettings(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const ext = await client.query(
      "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
    );
    // pgvector 的 hnsw.* 是占位 GUC，必须先把扩展加载进本会话才会出现在 pg_settings
    await client.query("LOAD 'vector'").catch(() => undefined);
    const settings = await client.query(
      `SELECT name, setting, source FROM pg_settings
       WHERE name IN ('hnsw.ef_search','hnsw.iterative_scan','hnsw.max_scan_tuples')
       ORDER BY name`,
    );
    const tables = await client.query(
      `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public' AND tablename='ag_rag_chunks'`,
    );
    return {
      version: ext.rows[0]?.extversion ?? null,
      settings: settings.rows,
      hasChunks: Number(tables.rows[0]?.n ?? 0) > 0,
    };
  } finally {
    await client.end();
  }
}

/**
 * 自我召回（self-recall）：拿库里真实的一条向量当 query，
 * 它自己理应排在第一。HNSW 近似索引能否把它找回来，就是 ANN 的召回质量。
 * 同时对比「精确扫描」结果，得出 recall@10。
 */
async function selfRecall(url: string, limit: number) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const total = await client.query(
      'SELECT count(*)::int AS n FROM ag_rag_chunks',
    );
    if (!total.rows[0]?.n) {
      return null;
    }
    const samples = await client.query(
      `SELECT id, embedding::text AS vec FROM ag_rag_chunks
       ORDER BY id LIMIT $1`,
      [SAMPLE],
    );

    const approx = new Set<string>();
    const exact = new Map<string, string>();
    for (const row of samples.rows) {
      const near = await client.query(
        `SELECT id FROM ag_rag_chunks ORDER BY embedding <=> $1::vector LIMIT $2`,
        [row.vec, limit],
      );
      for (const hit of near.rows) approx.add(hit.id);

      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL enable_indexscan = off');
        await client.query('SET LOCAL enable_bitmapscan = off');
        const gold = await client.query(
          `SELECT id FROM ag_rag_chunks ORDER BY embedding <=> $1::vector LIMIT $2`,
          [row.vec, limit],
        );
        for (const hit of gold.rows) exact.set(hit.id, hit.id);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    // 自我召回 = 近似结果里有多少条本身就是样本成员（都在精确 top10 里）
    let hit = 0;
    let totalSlots = 0;
    for (const id of approx) {
      totalSlots += 1;
      if (exact.has(id)) hit += 1;
    }
    return {
      rows: total.rows[0].n,
      samples: samples.rows.length,
      recallAt10: totalSlots ? Number((hit / totalSlots).toFixed(4)) : null,
    };
  } finally {
    await client.end();
  }
}

async function main() {
  const command = process.argv[2] || 'probe';
  const url = agentsDatabaseUrl();

  console.log(`agents 库: ${url.replace(/\/\/([^:]+):([^@]+)@/, '//$1:***@')}`);
  console.log(`角色:      ${ROLE}`);

  const info = await probeSettings(url);
  console.log(`\n=== 当前状态 ===`);
  console.log(`pgvector 版本: ${info.version ?? '未安装（CREATE EXTENSION vector 未执行）'}`);
  console.log(`ag_rag_chunks: ${info.hasChunks ? '存在' : '不存在（agents 迁移未跑）'}`);
  for (const row of info.settings) {
    console.log(`  ${row.name} = ${row.setting}  (来源: ${row.source})`);
  }

  if (!info.version) {
    console.log('\n没有 vector 扩展，无法继续。');
    return;
  }
  const [major, minor] = info.version.split('.').map((n: string) => Number(n));
  const hasIterative = major > 0 || minor >= 8;
  if (!hasIterative) {
    console.log(
      `\n⚠️  pgvector ${info.version} 不支持 hnsw.iterative_scan（0.8.0 才引入）。\n` +
        `    只能靠调大 hnsw.ef_search 缓解，过滤选择性高时召回仍会塌。\n` +
        `    升级方式见生产笔记：源码编译安装 pgvector >= 0.8.0。`,
    );
  }

  if (info.hasChunks) {
    const recall = await selfRecall(url, 10);
    if (recall) {
      console.log(
        `\n=== ANN 自我召回实测 ===\n` +
          `  样本 ${recall.samples} 条 / 全表 ${recall.rows} 行\n` +
          `  recall@10 = ${recall.recallAt10}`,
      );
      if (recall.recallAt10 !== null && recall.recallAt10 < 0.95) {
        console.log('  → 召回偏低，建议 apply 后重测对比。');
      }
    }
  }

  if (command === 'probe') {
    console.log('\n下一步：apply 应用推荐参数，或 rollback 还原。');
    return;
  }

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (command === 'apply') {
      await client.query(`ALTER ROLE "${ROLE}" SET hnsw.ef_search = ${EF_SEARCH}`);
      if (hasIterative) {
        await client.query(
          `ALTER ROLE "${ROLE}" SET hnsw.iterative_scan = '${ITERATIVE_SCAN}'`,
        );
      }
      console.log(`\n✅ 已应用：hnsw.ef_search = ${EF_SEARCH}`);
      if (hasIterative) {
        console.log(`✅ 已应用：hnsw.iterative_scan = '${ITERATIVE_SCAN}'`);
      }
      console.log('   改完要**重启 agents 服务**（连接池复用旧连接，吃不到新值）。');
      console.log('   验证：重启后重新跑 probe，看 pg_settings 的 source 是否变成 role。');
    } else if (command === 'rollback') {
      await client.query(`ALTER ROLE "${ROLE}" RESET hnsw.ef_search`);
      await client.query(`ALTER ROLE "${ROLE}" RESET hnsw.iterative_scan`);
      console.log('\n✅ 已还原（ALTER ROLE … RESET）');
      console.log('   同样需要重启 agents 服务才生效。');
    } else {
      console.error(`未知命令: ${command}（可用: probe / apply / rollback）`);
      process.exit(1);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
