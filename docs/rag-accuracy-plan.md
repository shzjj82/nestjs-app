# RAG 检索准确率提升 · 改动说明

分支：`feat/rag-accuracy`（从 `main` 切出）

> 原则：**默认行为完全不变**。所有新逻辑都由环境变量控制，不开就与改造前逐字一致；
> 索引改造走「新建版本列 → 重建 → 验证 → 原子切换」，随时可退回。

---

## 〇、真实数据实测结果（2026-12-10，基于生产语料）

### 怎么测的
1. 从生产 `ssh root@106.15.235.175 -p 1022` 导出 `agents` 库（含 **215 条真实向量**）
   与 `docs` 库（**58 篇真实文档**，wiki 29 / blog 28 / editor 1），恢复到本地 docker。
2. 用 `build-rag-eval-set.ts` 基于生产文档生成 **60 条标注集**（LLM 半自动 + 自动校验片段确在原文）。
3. 用 `rag-eval.ts --compare` 回放。

### 基线（= 当前生产行为）
| 指标 | 数值 |
|---|---|
| Recall@5 / @10 | **91.7% / 91.7%** |
| 答案片段命中率 | 75.0% |
| MRR | 0.832 |
| 平均分 | 0.549（中位数 0.546） |

### 四组配置对比
| 配置 | Recall@5 | 片段命中 | MRR | 平均耗时 |
|---|---|---|---|---|
| 基线（ef_search=40, iterative_scan=off） | 91.7% | 75.0% | 0.832 | 8.6ms |
| A: ef_search=100 + iterative_scan=strict_order | 91.7% | 75.0% | 0.832 | 9.8ms |
| B: A + 可见性压到 30% | 78.3% | 63.3% | 0.696 | 6.9ms |
| C: B + 分数下限 0.5 | **71.7%** | 61.7% | 0.644 | 7.7ms |

### 四个结论

1. **#1 在当前数据量下没有差异**。215 条向量一次就能扫完，HNSW 还没开始剪枝就找齐了。
   它要等向量上万条、且可见性过滤变严时才显出价值（上面的 B 组：可见性压到 30%
   后 Recall 立刻掉 13.4 个点）。**生产上量后必须重测这一项。**

2. **⚠️ 写死的 `RAG_HIT_SCORE = 0.5` 正在砍掉正确答案**。在新索引上实测：

   | 分数下限 | Recall@5 | 片段命中 | MRR |
   |---|---|---|---|
   | 不过滤 | **91.7%** | **76.7%** | **0.844** |
   | 0.50 | 86.7% | 71.7% | 0.810 |
   | 0.55 | 81.7% | 68.3% | 0.760 |
   | 0.60 | 78.3% | 61.7% | 0.739 |

   阈值越高越差 —— **固定绝对阈值在这里是净负面**。
   → 建议：阈值只用来判断「有没有依据」（看 top1 分数，决定走 grounded 还是 general），
   **不要**用它逐条筛片段；要筛就用相对阈值（例如「不低于 top1 的 80%」）。

3. **#4 结构化切分是有效的**。同一份 60 条标注集、同一批文档，只换切分方式：

   | 指标 | 旧切分（生产） | 新结构化切分 | 变化 |
   |---|---|---|---|
   | Recall@5 | 91.7% | 91.7% | 持平 |
   | 答案片段命中率 | 75.0% | **76.7%** | +1.7pp |
   | MRR | 0.832 | **0.844** | +0.012 |
   | 平均分 | 0.549 | **0.594** | +0.045 |
   | 分数中位数 | 0.546 | **0.606** | +0.060 |
   | 分数 < 0.5 的命中数 | 107 / 360 | **66 / 360** | −38% |

   召回持平但**排序更准、噪声更少**：命中片段命中率、MRR、平均分全线上升，
   低分命中少了 38%。分数整体上移正好缓解了上面第 2 条的阈值误杀。
   向量条数从 215 涨到 403（块级切分更细），存储与 embedding 成本相应上升。

4. **评测集是「同源生成」的**（问题由文档内容反推），所以 Recall 91.7% 偏乐观。
   真实用户提问更口语化、更跳跃，实际表现会低于这个数。这套数字用来做**改动前后的
   相对比较**是可靠的，当绝对值看会偏。

---

## 〇之二、#4 结构化索引的实测过程（可复现）

```bash
# 1) 起 agents（带结构化开关）
set -a && . ./.env && set +a
export RAG_STRUCTURED_INDEX=1
node dist/apps/agents/main.js

# 2) 用生产语料重建索引（29 篇 wiki 文档 → 403 块）
npx ts-node -T -r tsconfig-paths/register scripts/agents/reindex-rag-doc.ts wiki --all

# 3) 回放评测
npx ts-node -T scripts/agents/rag-eval.ts --set=eval/rag-eval-set.json
```

> 重建会**按 doc_id 删除旧向量**再写新向量（`indexDocument` 的既有行为）。
> 回滚方式：用 `.tmp-prod/prod-agents.dump` 恢复，或把 `RAG_MIN_VERSION` 指回 0
> 并从 dump 重新导入。

---

## 一、改动清单（按优先级）

### #1 pgvector 查询参数（零代码）

HNSW 是「先按向量距离取候选，再做 WHERE 过滤」。你的检索 SQL 带 `app_code` +
`visibility` + `team_id` 三层过滤，过滤越严实际返回越少。

- 新增：`scripts/infra/tune-pgvector.ts`
- 用法：
  ```bash
  npx ts-node -T scripts/infra/tune-pgvector.ts probe     # 看版本 + 测 ANN 自我召回
  npx ts-node -T scripts/infra/tune-pgvector.ts apply     # 应用 ef_search=100 + iterative_scan
  npx ts-node -T scripts/infra/tune-pgvector.ts rollback  # 还原
  ```
- 生效方式：`ALTER ROLE nestjs SET hnsw.ef_search = 100;`（**角色级默认**）
  → 改完要**重启 agents**，因为 TypeORM 连接池会复用旧连接。
- 回滚：`ALTER ROLE nestjs RESET hnsw.ef_search;`
- 前置：pgvector ≥ 0.8.0 才有 `iterative_scan`。
  本地 `pgvector/pgvector:pg16` 已是 **0.8.7**；生产当时源码编译的是 **0.7.4**，
  需要先升级（`SELECT extversion FROM pg_extension WHERE extname='vector';`）。

**本机实测数字**（pgvector 0.8.7，8000 行合成数据，可见性 2%，同一查询 `LIMIT 10`）：

| 参数 | 实际返回 |
|---|---|
| `ef_search=40, iterative_scan=off`（现状） | **2 / 10 行** |
| `ef_search=100, iterative_scan=relaxed_order` | **10 / 10 行** |
| `ef_search=400, iterative_scan=strict_order` | **10 / 10 行** |

即：在「过滤较严」的场景下，同样的查询默认参数只能带回五分之一的候选。
这就是「明明有却搜不到」的成因，也是这两个参数最直接的价值。
复现命令：`npx ts-node -T scripts/infra/verify-rag-recall.ts --rows=8000 --selectivity=2`

### #2 阈值可配置 + 搜索接口补阈值

原来 `RAG_HIT_SCORE = 0.5` 写死，且**只有对话链路**用它；
编辑器里的 `/rag/search` 是裸返回 topK，噪声直接甩给用户。

- `apps/agents/src/ai/env.ts`：新增 `ragHitScore()` / `ragMinScore()` / `ragRecallFactor()`
- `apps/agents/src/modules/chat/messages.ts`：阈值改走 `ragHitScore()`（默认 0.5，与原值一致）
- `apps/agents/src/modules/rag/rag.service.ts`：`search()` 支持 `minScore`；
  启用时**先按 `RAG_RECALL_FACTOR` 放大召回再按分数筛**，避免「HNSW 取 topK → 再过滤」
  把正确片段挡在门外。
- 新增环境变量（都不设 = 行为不变）：
  | 变量 | 默认 | 作用 |
  |---|---|---|
  | `RAG_HIT_SCORE` | 0.5 | 对话链路的命中阈值 |
  | `RAG_MIN_SCORE` | 未设置 | 检索时统一过滤分数下限；未设 = 不过滤 |
  | `RAG_RECALL_FACTOR` | 4 | 启用 minScore 时的召回放大倍数 |

### #3 长文静默截断

`chunkText` 之前写死 `slice(0, 80)`，超出的部分**静默丢弃**且无任何日志。

- `apps/agents/src/modules/rag/text/chunk.ts`：上限可传参，超过时打警告
- `apps/agents/src/ai/env.ts`：`ragMaxChunksPerDoc()`，默认 80（不变）
- 新增 `RAG_MAX_CHUNKS_PER_DOC`

### #4 索引侧结构化（Editor.js 块结构）

原来 `editorJsToText` 把整篇拍平成文本行，于是：header 的 `level` 丢失、
嵌套列表拍平、URL 混进向量文本、代码块与表格被按行切开。

- 新增 `apps/agents/src/modules/rag/text/editorjs-blocks.ts`
  - 按 `header.level` 维护标题栈，产出 `path`
  - 嵌套列表保留缩进层级
  - 附件/图片/链接的 URL **不进向量文本**，只进 `sourceKey`
  - 表格、代码块标记为 `atomic`
- 新增 `apps/agents/src/modules/rag/text/chunk-structured.ts`
  - 按块边界组装 chunk，同级标题下连续块合并
  - 表格/代码块单独成块，绝不切开
  - 每块带 `path` 与 `blockId`
- 新增迁移 `apps/agents/src/database/migrations/1760000004300-rag-chunk-structure.ts`
  - `ag_rag_chunks` 加 `heading_path text[]` / `source_block_id varchar(64)`
    / `embedding_version int` / `indexed_at timestamptz`
  - 全部可空或有默认值，旧数据不受影响
- `apps/agents/src/modules/rag/rag.service.ts`
  - `RAG_STRUCTURED_INDEX=1` 时走新路径；**默认关**
  - 标题路径前置进 embedding 文本（`content` 仍是给人看的原文）
  - `chunkIndex` 改为全局递增 —— 旧实现每个 piece 都从 0 开始，同一文档内序号重复
- 检索侧：`RAG_MIN_VERSION` 控制只认哪个版本的向量（默认 0 = 不限制）
- 契约：`AgentRagSource` 增加可选 `headingPath?: string[]`

### #0 评测基线

- `scripts/agents/build-rag-eval-set.ts`：用 LLM 依据文档原文生成「问题 → 答案原文片段」
- `scripts/agents/rag-eval.ts`：回放评测，输出 Recall@5 / Recall@10 / 答案片段命中率 / MRR
  / 分数分布；`--compare` 会跑四组配置对比，`--scores` 打印单条查询的分数分布（用来标定阈值）
- `scripts/infra/verify-rag-recall.ts`：用真实 embedding 造合成数据，复现并量化
  「HNSW + 过滤」的召回塌陷

---

## 二、上线顺序（重要）

```bash
# 0) 先量基线（不改任何东西）
npx ts-node -T scripts/infra/tune-pgvector.ts probe
npx ts-node -T scripts/agents/rag-eval.ts            # 有标注集后

# 1) 参数（零代码，可秒回滚）
npx ts-node -T scripts/infra/tune-pgvector.ts apply
# → 重启 agents → 再 probe 确认 source 变成 role

# 2) 阈值（可回滚）
export RAG_MIN_SCORE=0.55     # 先用 eval 脚本的分数分布定值
export RAG_RECALL_FACTOR=4

# 3) 结构化索引（需要重建，务必先备份）
export RAG_STRUCTURED_INDEX=1
npx ts-node -T scripts/agents/reindex-rag-doc.ts wiki --all
# 验证召回没下降后，再放开版本闸门：
export RAG_MIN_VERSION=1
```

**重建索引前先备份**：

```bash
pg_dump -h <host> -U nestjs -d agents -Fc -f agents-$(date +%F).dump
```

---

## 三、回滚

| 改动 | 回滚方式 |
|---|---|
| #1 参数 | `ALTER ROLE nestjs RESET hnsw.ef_search;` + 重启 agents |
| #2 阈值 | 去掉 `RAG_MIN_SCORE` 环境变量 |
| #3 上限 | 去掉 `RAG_MAX_CHUNKS_PER_DOC` |
| #4 索引 | `RAG_STRUCTURED_INDEX=0` + `RAG_MIN_VERSION=0`（立刻回到旧向量与旧切分） |

---

## 四、已知限制

- 评测集在本地几乎为空（`docs` 库里 wiki 只有 5 篇测试文档、正文都是「你好」），
  **本地跑不出有统计意义的数字**。评测集需要在有真实语料的环境生成并人工校。
- #5（BM25 混合检索）与 #6（rerank）本轮未做：前者需要决定用 PG `tsvector`（中文要装
  zhparser）还是外部 BM25，后者需要确定 rerank 模型的部署方式。建议等 #1~#4 的
  评测数字出来再决定投入。
- 生产 pgvector 若仍是 0.7.4，#1 的 `iterative_scan` 用不上，需要先升级扩展。
