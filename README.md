# NestJS MQTT 微服务 Monorepo

对外只暴露 **gateway:3000**。`usercenter`、`order`、`docs`、`upload`、`wechat`、`agents`、`recycle`、`notify` 通过 MQTT 通信，多个同名实例用 `$share` 共享订阅做负载均衡。

数据层使用 **PostgreSQL**（主库）和 **Redis**（缓存 / 会话），MQTT 用 Mosquitto。三种依赖都支持 **脚本安装** 和 **docker-compose**。

默认连接：

- `DATABASE_URL=postgres://nestjs:nestjs@127.0.0.1:5432/nestjs`
- `REDIS_URL=redis://127.0.0.1:6379`
- `MQTT_URL=mqtt://127.0.0.1:1883`

可复制 `.env.example` 为 `.env` 后按需修改。

## 本地开发

用 Docker 只起依赖（PostgreSQL + Redis + Mosquitto）：

```bash
npm run infra:up
```

再启动 gateway、usercenter、order、docs、upload、wechat、agents、recycle、notify：

```bash
npm run start:dev
```

管理后台（Next.js，端口 3100）：

```bash
npm run start:admin
```

浏览器打开 http://localhost:3100 ，用超级管理员 `admin` / `admin123` 登录（由 usercenter 首次启动种子写入，见 `SEED_ADMIN_*`）。

停止依赖：`npm run infra:down`，看日志：`npm run infra:logs`。

## 无 Docker：脚本安装 + PM2

适合 1 核小机器，进程比 Docker 更省内存。Linux 用 `sudo`，macOS 直接跑。

```bash
chmod +x scripts/infra/*.sh scripts/pm2/*.sh deploy/recycle/scripts/*.sh deploy/recycle/db/*.sh

# 1. 安装 PostgreSQL + Redis
sudo ./scripts/infra/install-db.sh
# 或分别安装：
# sudo ./scripts/infra/install-postgres.sh
# sudo ./scripts/infra/install-redis.sh

# 2. 安装并启动 MQTT
sudo ./scripts/infra/install-mosquitto.sh

# 3. 启动全部服务：gateway + usercenter + order + 3 个 docs + upload + wechat + 3 个 agents
npm run pm2:start

# 云上只跑网关，微服务在本地：
MQTT_URL=mqtt://127.0.0.1:1883 PORT=3000 bash scripts/pm2/start.sh gateway
```

常用命令：`pm2 status` / `pm2 logs` / `npm run pm2:restart` / `npm run pm2:stop`。  
开机自启：`pm2 startup && pm2 save`。

只跑部分服务的发布场景放在 `deploy/<场景>/`（环境变量、PM2、Compose、启动脚本都在该目录），约定见 `deploy/README.md`。回收最小部署：

```bash
cp deploy/recycle/.env.example deploy/recycle/.env   # 填密钥
npm run recycle:start            # 本机 PM2
# 或 npm run recycle:docker:up   # 容器
```

脚本默认只监听本机。如需远程连接：

```bash
sudo PG_BIND=0.0.0.0 ./scripts/infra/install-postgres.sh
sudo REDIS_BIND=0.0.0.0 ./scripts/infra/install-redis.sh
```

### 数据库备份到阿里云 OSS

每日 `pg_dump` 各业务库并上传 OSS，默认只保留最近 3 天（按对象 `LastModified` 清理）。需已配置 `OSS_*`，本机有 Node 与仓库依赖（`@aws-sdk/client-s3`）。

```bash
# 一次性试跑（经 SSH 连线上库机）
BACKUP_SSH=root@192.168.3.98 ./scripts/infra/backup-postgres-to-oss.sh

# 写入 crontab：每天 03:15
BACKUP_SSH=root@192.168.3.98 ./scripts/infra/backup-postgres-to-oss.sh install-cron
```

对象键形如 `db-backups/nestjs-app/20261109/nestjs-….dump.gz`。变量见 `.env.example`（`BACKUP_*`）。

## Docker Compose（推荐）

一次拉起 PostgreSQL、Redis、Mosquitto，以及 gateway、usercenter、order、docs、upload、wechat、recycle、notify、agents 各 1 个实例。请求地址始终是 `http://localhost:3000`。用户中心要多实例时再加 `--scale usercenter=3`。裁剪场景用 `deploy/<场景>/docker-compose.yml`。

```bash
npm run docker:up
```

或：

```bash
docker compose up --build
```

只起基础设施：

```bash
docker compose up -d postgres redis mosquitto
```

## 用户中心

一个人一行 `uc_users`。账密、多套微信小程序、多套支付宝小程序都是登录身份，挂在这个人上。手机号全局唯一，用来合并账号。登录后下发 **access token**（默认 2 小时）和 **refresh token**（默认 30 天），存在 **Redis**；过期用 `POST /auth/refresh` 换新的一对。

启动后会种子：

- 系统业务 `platform`（管理后台所在业务，开通全部模块）
- 接入端 `web`（账密）、`wechat`、`alipay`，归属 `platform`
- 平台级角色 `admin`（所有业务生效），`platform` 业务角色 `user`
- 管理员 `admin` / `admin123`（可用 `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` 覆盖）

除 `platform` 外，业务 code 只能在管理后台「业务管理」手动新建，系统不会自动生成。

### 业务隔离

数据按**业务 code** 隔离（博客、wiki 等各是一个业务），在管理后台「业务管理」维护：

- **请求头 `X-Biz-Code` 必填**。只认请求头，body / query 里的 `appCode` 会被网关丢弃。缺少返回 400，未登记或已停用返回 403，业务未开通该接口也返回 403（`platform` 始终全部开通）。
- **按接口开通**：在「业务管理 → 开通模块」里按微服务分组逐个开通接口，业务上存的是 `METHOD /path` 列表（`apis`）。接口名称和描述来自各微服务 handler 上的 `@ApiDoc({ name, description })`，模块名来自 `ApiDocsModule.forService({ service, label, pattern })`；网关通过 `GET /biz-modules` 汇总，服务离线时只显示 `METHOD /path`。
- **登录即入会**：用户第一次登录某业务时自动成为成员，并获得该业务的默认角色；管理员可在成员里停用或改角色。
- **token 绑定业务**：拿 A 业务的 token 访问 B 业务返回 403；只有平台管理员可以跨业务。
- **权限 = 业务角色 ∩ 业务能力包**。能力包是该业务允许使用的功能点上限；平台级角色（`admin`）不受能力包限制。
- 修改能力包、角色权限、成员角色后，相关用户 token 立即吊销，需要重新登录。
- 旧 refresh token 不含业务信息，升级后需要重新登录。

用户中心、角色、功能点、业务、接入端、微信小程序等管理接口只能在 `platform` 业务下调用。

### 注册 / 登录 / 查询

```bash
# 注册到 blog 业务（phone 可选；已被占用则 409，请登录后绑定以合并）
curl -X POST http://localhost:3000/auth/register \
  -H 'X-Biz-Code: blog' \
  -H 'Content-Type: application/json' \
  -d '{"username":"carol","password":"pass123","nickname":"Carol","phone":"13800138000"}'

# 账密登录（username 也可以填手机号）；管理员登录 platform
curl -X POST http://localhost:3000/auth/login \
  -H 'X-Biz-Code: platform' \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}'

# 刷新 Token（旧 refresh 立即作废，返回新的一对；业务头须与签发时一致）
curl -X POST http://localhost:3000/auth/refresh \
  -H 'X-Biz-Code: blog' \
  -H 'Content-Type: application/json' \
  -d '{"refreshToken":"<refreshToken>"}'

# 当前用户
curl http://localhost:3000/auth/me \
  -H 'X-Biz-Code: blog' \
  -H "Authorization: Bearer <token>"

# 查询用户（需要 user.query，platform 业务）
curl 'http://localhost:3000/users?keyword=carol' \
  -H 'X-Biz-Code: platform' \
  -H "Authorization: Bearer <token>"

# 新建业务（需要 business.manage），会自动生成默认角色 user
curl -X POST http://localhost:3000/businesses \
  -H 'X-Biz-Code: platform' \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"code":"blog","name":"博客","apis":["GET /docs/documents","POST /upload"]}'
```

### 接入端（多套微信 / 支付宝小程序）

`uc_clients` 是业务下的登录入口，每个接入端归属一个业务。微信小程序在用户中心只存 **wechatAppId**（指向哪一套），**appSecret 在微信服务登记**，列表不回传密钥。业务下同类型只有一个接入端时可省略 `clientCode`，有多个时登录要传 `clientCode` 选择。

```bash
# 微信登录（openid 由 wechat 服务按 appId 兑换）
curl -X POST http://localhost:3000/auth/wechat \
  -H 'X-Biz-Code: mall' \
  -H 'Content-Type: application/json' \
  -d '{"clientCode":"mall-wechat","code":"wx-login-code","nickname":"小程序用户","phone":"13800138000"}'

# 支付宝登录
curl -X POST http://localhost:3000/auth/alipay \
  -H 'X-Biz-Code: mall' \
  -H 'Content-Type: application/json' \
  -d '{"code":"alipay-auth-code","nickname":"支付宝用户"}'

# 给业务登记接入端，wechatAppId 必须已在微信服务存在
# 接入端的 code 用 clientCode 传；请求体里的 appCode 会被网关丢弃（那是调用方身份字段）
curl -X POST http://localhost:3000/clients \
  -H 'X-Biz-Code: platform' \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"businessId":"<业务 id>","clientCode":"mall-wechat","name":"商城小程序","type":"wechat_mp","wechatAppId":"wxaaaaaaaa"}'
```

登录可带 `phone`，与账密账号合并。微信登录签发的 token 会话里会带 **wechatAppId**（真正的微信小程序 appId），刷新后仍保留，用来区分属于哪一套小程序。

### 微信服务（多套 appId / secret）

独立进程 + 独立库 `wechat`。在这里维护多套小程序凭证，并提供 access_token、openid 兑换、小程序码、手机号。不存用户。

```bash
# 列出已登记小程序（不回传 secret）
curl http://localhost:3000/wechat/miniprograms \
  -H "Authorization: Bearer <token>"

# 登记两套小程序（需要 wechat.manage）
curl -X POST http://localhost:3000/wechat/miniprograms \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"code":"mall","name":"商城","appId":"wxaaaaaaaa","secret":"secret-a"}'

curl -X POST http://localhost:3000/wechat/miniprograms \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"code":"crm","name":"客服","appId":"wxbbbbbbbb","secret":"secret-b"}'

# 轮换某一套的 secret
curl -X PATCH http://localhost:3000/wechat/miniprograms/<id> \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"secret":"secret-a-rotated"}'

# 小程序码（需要 wechat.qrcode），用业务 code 或微信 appId
curl -X POST http://localhost:3000/wechat/qrcode \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"code":"mall","scene":"order=1","page":"pages/index/index"}' \
  -o qrcode.png

# 手机号：mpCode/appId 选小程序，phoneCode 是 getPhoneNumber 的动态令牌
curl -X POST http://localhost:3000/wechat/phone \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"mpCode":"mall","phoneCode":"the-phone-code"}'
```

### 智能体（OpenAI 兼容 chat + RAG）

独立进程 `agents`。密钥只放在该服务：`AI_API_BASE` / `AI_API_KEY` / `AI_MODEL`（默认 `deepseek-flash`）/ `AI_EMBEDDING_MODEL` / `AI_TIMEOUT_MS`。对话经 LangChain 调用 DeepSeek；OCR 与 ASR 走 DeepSeek 工具接口。其它业务走网关，带 `X-Biz-Code` 和登录 JWT。Postgres 需 **pgvector**（`npm run infra:up` 已用 `pgvector/pgvector:pg16`）。

```bash
# 同步：等完整 reply（网关对该 RPC 默认 90s）
curl -X POST http://localhost:3000/agents/chat \
  -H 'X-Biz-Code: blog' \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"写一句开场白"}]}'

# RAG：按当前账号可见文档检索后回答
curl -X POST http://localhost:3000/agents/chat \
  -H 'X-Biz-Code: blog' \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"rag":true,"messages":[{"role":"user","content":"根据我的文档总结要点"}]}'

# 仅检索
curl -X POST http://localhost:3000/agents/rag/search \
  -H 'X-Biz-Code: blog' \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"query":"合同付款","topK":5}'
```

未配 `AI_API_KEY` 时 `GET /agents/chat/status` 为 `{ enabled: false, model }`，chat 返回 503 `AI_NOT_CONFIGURED`。

### 绑定手机号（合并账号）

不发短信。手机号必须是 11 位大陆号（支持 `+86` / `86` 前缀）。同一手机号只能属于一个用户。

```bash
# 登录后绑定；若手机号已被另一账号占用，则合并并返回合并后用户的新 token
curl -X POST http://localhost:3000/auth/bind-phone \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"phone":"13800138000"}'
```

合并规则：优先保留有密码+用户名的账号，分数相同则保留更早创建的。第三方身份和角色都会迁到保留侧。

### 权限与角色组

功能点全站一套；角色归属业务（编码在业务内唯一），另有平台级角色 `admin` 拥有全部功能点、在所有业务生效。业务角色实际生效的功能点 = 角色勾选 ∩ 业务能力包。

```bash
# 功能点列表
curl http://localhost:3000/permissions \
  -H "Authorization: Bearer <token>"

# 角色组勾选功能点
curl -X PUT http://localhost:3000/roles/<roleId>/permissions \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"permissionIds":["...","..."]}'

# Excel 导出（功能点 + 角色勾选两个 sheet）
curl -L http://localhost:3000/permissions/export \
  -H "Authorization: Bearer <token>" \
  -o permissions.xlsx

# Excel 导入
curl -X POST http://localhost:3000/permissions/import \
  -H "Authorization: Bearer <token>" \
  -F file=@permissions.xlsx
```

Excel「功能点」表头：`模块 / 功能编码 / 功能名称 / 描述 / 排序`。  
「角色勾选」表头：`功能编码 / 功能名称 / <角色编码>...`，单元格填 `是` / `否`。

## 接口

网关默认按 `libs/common/src/gateway-routes.ts` 自动转发。表上可配 `auth`、`permissions`、`scope`（`platform` / `business`）；新增 `business` 接口时在对应微服务 handler 上加 `@ApiDoc`；`override: true` 的接口走手写 Controller。除 `/health`、各服务探活和 `/auth/logout` 外，所有接口都要带 `X-Biz-Code`。下面的管理接口（用户、账户、业务、接入端、角色、功能点、微信小程序）只能在 `platform` 业务下调用。

- `POST /auth/register` / `POST /auth/login` / `POST /auth/wechat` / `POST /auth/alipay` / `POST /auth/refresh` — 公开
- `GET /auth/me` — 需要登录
- `POST /auth/logout` — 可带 access Token，或 body 里只传 `refreshToken`
- `GET /users` / `GET /users/:id` — `user.query`
- `POST /users` / `PATCH /users/:id` — 对应用户权限
- `PATCH /accounts/:id`（启停 / 重置密码）/ `PUT /accounts/:id/roles`（角色挂在账户上）— 对应用户权限
- `GET|POST /businesses`、`GET|PATCH /businesses/:id`、`PUT /businesses/:id/permissions`（能力包）、`GET /businesses/:id/members`、`PATCH /businesses/:id/members/:memberId` — `business.manage`
- `GET|POST|PATCH /clients` — `client.manage`，Web / 微信 / 支付宝接入端，`GET` 可带 `?businessId=`
- `GET|POST|PATCH|DELETE /roles` 、 `PUT /roles/:id/permissions` — `role.manage`，`GET` 可带 `?businessId=`，新建必须带 `businessId`
- `GET|POST|PATCH|DELETE /permissions` — `permission.manage`
- `GET /permissions/export` / `POST /permissions/import` — Excel，手写覆盖
- `GET|POST|PATCH /wechat/miniprograms` — `wechat.manage`，多套 appId / secret
- `POST /wechat/qrcode` — `wechat.qrcode`，返回 PNG
- `POST /wechat/phone` — 登录后按已登记小程序换手机号
- `GET /health` — 聚合 gateway / usercenter / order / docs / upload / wechat / agents / notify 状态与版本
- `GET /notifications` / `GET /notifications/unread-count` / `GET /notifications/:id` — 登录后看当前业务下本人的通知
- `POST /notifications/:id/read` / `POST /notifications/read-all` — 标记已读，并推 socket
- `POST /notifications` — `notify.send`，管理端投递通知
- `GET|POST /todos`、`POST /todos/:id/done`、`POST /todos/:id/cancel` — 本人待办
- `POST /todos/assign` — `todo.assign`，指派待办
- `GET /notifications/socket` — WebSocket，查询参数 `token` 与 `bizCode`
- `GET /orders` / `GET /orders/:id` — 无需登录
- `GET /agents/health` / `GET /agents/chat/status` — 探活与是否已配置模型（不回密钥）
- `POST /agents/chat` — `sync` 默认 true 返回 `{ reply, conversationId }`；可传 `conversationId` 续写；`sync: false` 时 SSE 流式（最终 `reply` 事件含 `conversationId`）
- `GET/PATCH/DELETE /agents/conversations` — 历史会话列表、详情（含消息）、重命名、删除

## 消息通知

独立进程 `notify`，独立库 `notify`。分成两类：

- **通知**：只读收件箱，已读后仍保留。功能点 `notify.inbox`。
- **待办**：`open / done / cancelled`。本人可新建、完成、取消。功能点 `todo.inbox`。管理端用 `todo.assign` 调 `POST /todos/assign` 指派给别人。

HTTP 都走网关，需要登录和 `X-Biz-Code`。创建、已读、完成、取消后，网关把事件推到 WebSocket：

`ws://127.0.0.1:3000/notifications/socket?token=<accessToken>&bizCode=<业务>`

连上后先收到 `{ "type": "ready" }`，之后是 `{ "type": "event", "kind": "notice"|"todo", "action": "created"|"updated"|"read-all", "item": ... }`。浏览器不能自定义头，所以 token 和业务放在查询参数里。

其它微服务注入 `NotifyClientModule`：`send(...)` 发通知，`createTodo(...)` 建待办。内部密钥是 `NOTIFY_INTERNAL_KEY`。

```bash
curl http://localhost:3000/notifications \
  -H 'X-Biz-Code: blog' \
  -H "Authorization: Bearer <token>"

curl -X POST http://localhost:3000/todos \
  -H 'X-Biz-Code: blog' \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"title":"补资料","content":"请上传合同","dueAt":"2026-12-01T00:00:00.000Z"}'
```

## 管理后台

独立 Next.js 应用 [`web/admin`](web/admin)（Tailwind + shadcn 风格），端口 **3100**，经 gateway 管理用户/角色/功能点/业务/微信小程序/文档/上传与运维状态。与 `apps/` 下的 Nest 微服务分离存放；环境变量共用仓库根目录 `.env`（`GATEWAY_URL`、`ADMIN_BIZ_CODE` 等，见 `.env.example`）。

```bash
npm run start:admin
# 默认账号 admin / admin123（usercenter 种子）
```

详见 [`web/admin/README.md`](web/admin/README.md)。
- `POST /orders` — 需要登录，并注入 `operatorId`

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["token"])')

curl -X POST http://localhost:3000/users \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"username":"carol","password":"pass123","nickname":"Carol"}'

curl -X POST http://localhost:3000/orders \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"userId":"<userId>","item":"键盘","amount":199}'
```
