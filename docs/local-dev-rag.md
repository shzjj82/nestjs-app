# 本地联调：知识库检索（前端 + 后端 + 生产数据）

## 一、环境现状

**本地已完整同步生产数据（2026-12-10），账号密码与生产一致**：

| 库 | 内容 | 核对 |
|---|---|---|
| `nestjs` | 8 用户 / 8 账号 / 6 角色 / 54 权限 / 4 业务 / 4 接入端 / 2 团队 | ✓ 与生产一致 |
| `agents` | 215 条向量（生产原样，embedding_version=0） | ✓ |
| `docs` | 58 篇文档 + 3 分类（wiki 服务实际用的库） | ✓ |
| `wiki` | 遗留库：11 篇文档 + 2 团队（服务不连它） | ✓ |
| `recycle` | 品牌 9 / 型号 33 / 类型 2 / 门店 3 | ✓ |
| `wechat` | 小程序 1 | ✓ |
| `notify` | 待办 155 / 事件 12 | ✓ |
| `order` | 空（仅结构） | ✓ |

- **账号与生产相同**（口令不写入仓库）：`admin`、`zhangjingjie`、`dev@163.com`、`Phoenie`、
  `hu_xinyu`、`shzjj82@163.com`，另有两个微信 openid 账号
- 备份在 `.tmp-prod/`（`prod-*.dump`）与 `.tmp-prod/local-*-before.sql`
- 前端 `animalisland-blog`（myblog editor）→ `apps/editor`，Vite 端口 5174

## 二、起服务（按顺序，缺下游会出问题）

```bash
cd /Users/zhangjingjie/Documents/code/nestjs
npx nest build                       # 编译全部

node dist/apps/usercenter/main.js > /tmp/svc-usercenter.log 2>&1 &
node dist/apps/notify/main.js     > /tmp/svc-notify.log 2>&1 &   # wiki 的催办依赖它
node dist/apps/agents/main.js      > /tmp/svc-agents.log 2>&1 &    # HTTP 3006
node dist/apps/wiki/main.js         > /tmp/svc-wiki.log 2>&1 &
node dist/apps/gateway/main.js      > /tmp/svc-gateway.log 2>&1 & # HTTP 3000
```

> **顺序很重要**：wiki 启动时会立刻做一次待办催办补发（catch-up），要调 notify；
> notify 不在会超时。**这条链路现已加上 catch，不会再崩进程**（见下）。

## 三、前端

```bash
cd /Users/zhangjingjie/Documents/code/animalisland-blog
# .env 里 GATEWAY_BASE_URL 指向本地网关
pnpm --filter @myblog/shared build
pnpm --filter @myblog/editor dev      # http://localhost:5174
```

`.env` 当前值：`GATEWAY_BASE_URL=http://127.0.0.1:3000`
（改回生产：`https://api.championsea.online`）

## 四、自测命令

```bash
# 1) 登录
curl -s -X POST http://127.0.0.1:3000/auth/login \
  -H 'content-type: application/json' -H 'X-Biz-Code: wiki' \
  -d '{"username":"admin","password":"admin123"}'

# 2) 纯检索
curl -s -X POST http://127.0.0.1:3000/wiki/agents/rag/search \
  -H 'content-type: application/json' -H 'X-Biz-Code: wiki' \
  -H "Authorization: Bearer <token>" \
  -d '{"query":"React Fiber 是什么","topK":5}'

# 3) 对话 + 检索（前端走这条）
curl -s -X POST http://127.0.0.1:3000/wiki/agents/chat \
  -H 'content-type: application/json' -H 'X-Biz-Code: wiki' \
  -H "Authorization: Bearer <token>" \
  -d '{"sync":true,"rag":true,"messages":[{"role":"user","content":"React Fiber 是什么？"}]}'
```

## 五、实测抓到的两个真 bug（已修）

### 1. wiki 进程会被未处理的 Promise 拒绝杀死
`apps/wiki/src/modules/todos/todo-reminder.ts` 的 `onApplicationBootstrap` 里
`void this.remind(new Date(), 'catch-up')` **漏了 `.catch()`**（同文件 `arm()` 里的
那次有）。notify 不可用时这次调用 15 秒后超时 → 未处理的拒绝 → Node 当成
`unhandledRejection` → **整个 wiki 进程退出**。
生产上 notify 偶发不可用/重启时同样会崩。
→ 已按 `arm()` 的写法补上 catch（记 warn 日志）。

### 2. agents 检索 SQL 参数个数对不上 → 检索 503
`apps/agents/src/modules/rag/rag.service.ts` 的 `search()` 里，
版本条件写成 `minVersion > 0 ? 'AND embedding_version >= $5' : ''`，
于是 `minVersion=0` 时 `$5` 不出现在 SQL 里，而参数表仍有 5 个 →
`bind message supplies 5 parameters, but prepared statement requires 4` → 网关 503。
（评测脚本不经过这条路径，所以评测跑得通、真实调用却挂。）
→ 改成条件恒定存在：`AND embedding_version >= $5`（`minVersion=0` 等价于不过滤）。

## 六、检索链路验证结果（生产语料 + 结构化索引）

```
查询「React Fiber 是什么」→
  0.792  Fiber详解   数据类型：普通对象…
  0.772  Fiber详解   几个关键字段 - 链表树结构…
  0.758  Fiber详解   一、Fiber 是什么…
  0.739  Fiber详解   【代码：javascript】const fiber = { tag: 0, …
  0.739  Fiber详解   Fiber详解…
  标题路径: ['Fiber详解', '一、Fiber 是什么', '数据类型：普通对象']
```

代码块被识别为 `【代码：javascript】` 且完整未截断；标题路径逐层保留。

## 七、索引重建（改切分后必须重跑）

```bash
cd /Users/zhangjingjie/Documents/code/nestjs
export RAG_STRUCTURED_INDEX=1
node dist/apps/agents/main.js &                       # 带开关启动
npx ts-node -T -r tsconfig-paths/register scripts/agents/reindex-rag-doc.ts wiki --all
```

注意：重建会**按 doc_id 删除旧向量**再写新向量（`indexDocument` 既有行为）。
回滚：`.tmp-prod/prod-agents.dump` 恢复，或 `RAG_MIN_VERSION=0` + 重新导入。


## 八、全量同步生产的做法（下次还要用）

```bash
# 1) 一次性连生产，导出全部业务库（避免连续 ssh 触发密码提示）
ssh -o BatchMode=yes -p 1022 root@106.15.235.175 \
  'export PGPASSWORD="$PGPASSWORD"; mkdir -p /tmp/prod-sync; for db in agents docs nestjs order recycle wechat notify wiki; do
     pg_dump -h 127.0.0.1 -U nestjs -Fc -d $db -f /tmp/prod-sync/$db.dump; done; tar czf - -C /tmp prod-sync' \
  | tar xzf - -C .tmp-prod/

# 2) 停掉所有本地服务（否则连着库，DROP TABLE 会被卡住）

# 3) 删库重建 + 恢复（比 DROP TABLE 可靠，绝无残留）
for db in agents docs nestjs order recycle wechat notify wiki; do
  docker exec nestjs-postgres-1 psql -U nestjs -d postgres -c "DROP DATABASE IF EXISTS $db;"
  docker exec nestjs-postgres-1 psql -U nestjs -d postgres -c "CREATE DATABASE $db;"
  docker cp .tmp-prod/prod-sync/$db.dump nestjs-postgres-1:/tmp/$db.dump
  docker exec nestjs-postgres-1 pg_restore -U nestjs -d $db /tmp/$db.dump
done

# 4) 补本地新增的列（生产没有这些迁移）
#    ag_rag_chunks: heading_path / source_block_id / embedding_version / indexed_at

# 5) 清 Redis（业务注册、会话缓存）
docker exec nestjs-redis-1 redis-cli FLUSHALL
```

**踩过的坑**：
- `pg_restore --clean` 会 `DROP EXTENSION vector`，连带删掉所有带向量列的表 —— 千万别用；
  正确做法是删库重建。
- 服务还在跑时 `DROP TABLE` 会静默失败（旧行残留，users 15 vs 生产 8），
  所以要先停服务、删库重建。
- 连续 ssh 会触发密码提示，用 `BatchMode=yes` 或单次连接里循环导出。
- 生产的 `WIKI_DATABASE_URL` 指向 **docs 库**，`wiki` 库是遗留空库；
  本地不设 `WIKI_DATABASE_URL` 时默认值也是 docs —— 一致。


## 九、网络搜索（SearXNG）

**为什么本地一开始没有联网能力**：agents 的 `searxngUrl()` 读 `SEARXNG_URL`，
留空即「本次对话不联网」（`web-search.ts:11`）。生产的 `.env` 里有
`SEARXNG_URL=http://127.0.0.1:8888`，本地 `.env` 没配 → 功能直接消失。

**生产怎么跑的**：docker 容器 `searxng`，端口只绑 `127.0.0.1:8888`，
并挂载 `/root/searxng/settings.yml`（关键是要开 `formats: [html, json]`，
默认只有 html，`web-search.ts` 请求的是 `format=json`）。

**本地起法**（配置仓库里已有 `deploy/searxng/settings.yml`，与生产一致）：

```bash
# 拉镜像需要 Docker Desktop 的凭证助手在 PATH 里
export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"
docker pull searxng/searxng:latest

docker run -d --name searxng -p 127.0.0.1:8888:8080 \
  -e SEARXNG_BASE_URL=http://127.0.0.1:8888/ \
  -v "$PWD/deploy/searxng/settings.yml:/etc/searxng/settings.yml:ro" \
  searxng/searxng:latest

# .env 里补上（已加）
# SEARXNG_URL=http://127.0.0.1:8888
# WEB_SEARCH_TIMEOUT_MS=3000
```

验证：

```bash
curl -s "http://127.0.0.1:8888/search?q=React+Fiber&format=json&language=zh-CN" \
  -H 'Accept: application/json' | head -c 200
```

**协作行为实测**（`/wiki/agents/chat`）：

| 问题 | rag=true | rag=false |
|---|---|---|
| React Fiber 是什么 | 用知识库（1 条来源，带 `{{cite:0}}`） | 纯模型知识 |
| React 19 什么时候发布 | **走 web**（来源 0 条，答案带掘金链接） | 纯模型知识（也答对了） |
| 虚拟 DOM 和 Fiber 哪个先出来 | 用知识库（2 条来源，"按你给的资料"） | 纯模型知识 |

即：知识库有 → 引用知识库；没有 → 联网补。分工正常。

## 十、多维度测试结论（2026-12-10，生产语料）

工具：`scripts/agents/rag-eval-deep.ts`（标注集 60 条 + 难例集 8 条，
`eval/rag-eval-set.json` / `eval/rag-hard-set.json`）

### A/B：旧切分（生产原样） vs 结构化切分

| 指标 | A 旧切分 | B 结构化 | 变化 |
|---|---|---|---|
| Recall@1 | 78.3% | 76.7% | −1.7pp |
| Recall@3 | 90.0% | 88.3% | −1.7pp |
| Recall@5 / @10 | 91.7% / 95.0% | 91.7% / 95.0% | 持平 |
| MRR | 0.845 | 0.832 | −0.013 |
| **答案片段命中** | 78.3% | **85.0%** | **+6.7pp** |
| 片段@1 / @3 | 56.7% / 70.0% | 60.0% / 68.3% | +3.3 / −1.7pp |
| 块精确率 | 8.2% | 9.3% | +1.2pp |
| 平均分 | 0.516 | 0.558 | +0.042 |
| 难例命中 | 7/7 | 7/7 | 持平 |
| 无答案题最高分 | 0.365 | 0.369 | 持平（都不硬答） |

**怎么读这组数**：
- 文档级 Recall 基本持平；@1/@3 的 −1.7pp 是 **1 条 query** 的差别，
  而同一配置重复跑的波动就有 ±3pp（同一份 A 组两次跑出 75.0% 与 78.3%），
  所以这两项在噪声范围内。
- **真正稳定的改进是「答案片段命中 +6.7pp」**：结构化切分后，返回的片段更常
  完整包含答案原文（标题路径、表格表头、代码围栏不再被切碎）→ 模型基于片段作答
  的可用性直接提高。
- 难例 8 维度（标题原文 / 专有名词 / 代码标识符 / 口语化 / 版本号 / 跨文档 /
  否定式 / 无答案）**两种切分都是 7/7**，且无答案题最高分都 < 0.4，不会硬答。

### 阈值的影响（当前生产用 0.5）

| minScore | Recall@5 | MRR |
|---|---|---|
| 不过滤 | 91.7% | 0.844 |
| 0.50 | 86.7% | 0.810 |
| 0.55 | 81.7% | 0.760 |
| 0.60 | 78.3% | 0.739 |

**固定绝对阈值是净负面**（0.5 砍掉 5pp 召回）。建议阈值只用于判断「有没有依据」
（看 top1），逐条筛片段改用相对阈值。

### pgvector 参数（#1）
215 条向量下与默认参数**完全无差异**（一次扫完，HNSW 还没开始剪枝）；
把可见性压到 30% 后 Recall 掉 13.4pp 才显出问题。**生产上量到几万条后必须重测。**


## 十一、【安全】检索可见性与文档列表不一致（已修）

### 现象
用 hu_xinyu（普通账号）搜「Fiber详解」「虚拟 DOM」等能命中，但这些页面在
**文档列表里是看不见的**（scope=public / feed 都是 0/6）。

### 根因
- 文档列表的规则是「**父私有 → 子树整棵隐藏**」
  （`applyDocumentVisibility` 的 `under_hidden` 递归 CTE）；
- 而 RAG 索引只记文档**自身**的 `visibility`（`parseIndexPayload`）→
  父文档 private、子页面 public 时，子页面被标成 **public**，
  检索条件 `visibility='public'` 直接放行 → **任何登录用户都能搜到别人的私有子树**。

生产库里 17 篇 public 文档**全部是私有父文档的子页面**，分属 4 个不同作者，
所以这个漏洞覆盖了几乎全部知识内容。

### 修复
可见性判定收敛到**单一数据源**：

1. `libs/common/src/mqtt/patterns.ts` 新增 `WIKI_POST_EFFECTIVE_SCOPE`
   （`wiki.post.effectiveScope`）；
2. `apps/wiki` / `apps/docs` 的 `DocumentsService.effectiveScope(docId)`：
   沿祖先链找**最近的私有祖先**，返回
   `{ visibility: 'private', authorId: 祖先作者, teamId: 祖先团队 }`；
   没有私有祖先就按文档自身返回；
3. `apps/agents` 的 `indexDocument`：**不再只信 payload 里的 visibility**，
   索引前向 wiki 问一次有效可见范围；问不到就按 `private` 处理
   （宁可搜不到，也不能泄露）；
4. `RagNotify`（wiki/docs）改为复用同一个 service 方法，不再各算一套。

> 关键点：**判定逻辑必须在 wiki 一处**。之前只在 `RagNotify.index` 里改是无效的 ——
> 批量重建脚本 `reindex-rag-doc.ts` 自己读库发 MQTT，绕过了 wiki，
> 结果重建出来仍是 public（第一次修复就踩了这个坑）。

### 验证
```bash
# hu_xinyu 搜他人私有父文档下的子页面
→ 0 条命中（修复前 5/6 命中）✓
# 张晶杰（这些子页的父文档作者）搜自己的
→ 3 条命中 ✓ 没有误伤文档所有者
```

### 重建索引（修复后必须重跑）
```bash
npx ts-node -T -r tsconfig-paths/register scripts/agents/reindex-rag-doc.ts wiki --all
# 215 条全部变成 private —— 这是正确的：库里 17 篇 public 全是私有父的子页
```

### 对评测数字的影响（重要）
修复前的评测是**直连数据库**跑的，没有可见性过滤 → 算的是「越权视角」，
Recall@5 91.7% 是**虚高**的。

`rag-eval-deep.ts` 已加 `--as=<登录名>` 参数，按检索者视角过滤并区分
「可达 / 不可达」用例：

| 视角 | 可达用例 | Recall@1 | Recall@3 | Recall@5 | MRR | 片段命中 |
|---|---|---|---|---|---|---|
| 普通用户 hu_xinyu | 6 / 60 | 100% | 100% | 100% | 1.000 | 100% |
| 文档作者 shzjj82@163.com | 29 / 60 | 75.9% | 82.8% | 86.2% | 0.805 | 75.9% |

- 普通用户**在自己可见的 6 条里召回 100%** —— 检索本身没问题；
- 作者视角 Recall@5 86.2% 才是「真实可用」水平；
- **但普通用户可达的内容只有 6/60** → 库里几乎没有真正对所有人公开的内容，
  这是「检索不准」的另一个根源：搜什么都只能返回替代内容。

### 生产上线注意
修复上线后，普通用户能检索到的内容会从 166 条降到 **0 条**（当前库里没有真正
public 的文档）。这是**与文档列表一致的预期行为**，不是新 bug。
如果希望某些知识对所有人可见，需要把**父文档**也设为 public（或把内容提到根级）——
块级编辑器的可见性是继承的，改子页面没用。
