# litmatrix server（Go 后端）

单进程 HTTP 服务，给前端提供三件事：**AI 增强抽取**、**矩阵分享**、**健康检查**。
没有 CGO 依赖，`go build` 出来的二进制可以直接拷走；数据落在一个 SQLite 文件里。

## 技术栈

- Go 1.26，只用标准库 `net/http`（Go 1.22+ 的方法 + 路径路由，无 gin/echo）
- SQLite 驱动 `modernc.org/sqlite`（纯 Go 移植，**不需要 CGO**，`CGO_ENABLED=0` 也能构建）
- LLM 走 OpenAI 兼容接口：`$LLM_BASE_URL/chat/completions`

## 构建与启动

```bash
cd server
go mod tidy
go build -o bin/litmatrix-server.exe .   # 或 go build ./...
./bin/litmatrix-server.exe
```

启动后默认监听 `http://127.0.0.1:8788`（`HOST` 默认回环，公网请由反向代理转发）。
`Ctrl+C` 优雅关闭：在途请求最多再等 100 秒（`shutdownGrace`，可用 `SHUTDOWN_GRACE_SECONDS` 覆盖），
超时则强制断开剩余连接并**正常退出**（不是报错退出）；宽限期必须大于 LLM 的 90 秒硬超时，否则会砍掉在途抽取。
再按一次 `Ctrl+C` 立即强制关闭。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址。**默认只绑回环**，公网部署由反向代理转发；确实要直接对外才写 `0.0.0.0` / `::` |
| `PORT` | `8788` | 监听端口 |
| `DB_PATH` | `./data.db` | SQLite 文件路径，父目录不存在会自动创建 |
| `API_TOKEN` | 空 | 写接口（`POST /api/matrix`、`POST /api/extract`）的 Bearer 令牌，客户端带 `Authorization: Bearer <token>` |
| `SHUTDOWN_GRACE_SECONDS` | `100` | 优雅关闭宽限期（秒），须大于 LLM 的 90 秒超时；非法值忽略并用默认值 |
| `TRUSTED_PROXIES` | 空 | 逗号分隔的 CIDR 或裸 IP。**只有** TCP 对端命中这些段时才解析 `X-Forwarded-For` |
| `ALLOWED_ORIGINS` | 空 | 逗号分隔的跨域白名单，例如 `http://localhost:5173,https://share.example`。**绝不默认 `*`**：留空时只放行本机 origin，要跨域必须显式配置 |
| `LLM_BASE_URL` | 空 | OpenAI 兼容服务根地址，例如 `https://api.deepseek.com/v1`（末尾 `/` 会被去掉） |
| `LLM_API_KEY` | 空 | Bearer 密钥，**只进请求头，绝不写日志** |
| `LLM_MODEL` | 空 | 模型名 |
| `LLM_EXTRA_HEADERS` | 空 | **JSON 对象字符串**，附加到 LLM 请求头，供需要自定义头的兼容网关使用，例如 `{"x-opencode-session":"xxxx"}` |

`LLM_BASE_URL` 结尾**带不带 `/v1` 都可以**（由 `chatURL()` 统一拼接）：

```
https://host/v1                   → https://host/v1/chat/completions
https://host                      → https://host/v1/chat/completions   （自动补 /v1）
https://host/openai/v1beta        → https://host/openai/v1beta/chat/completions
https://host/v1/chat/completions  → 原样使用
```

启动日志会打印最终拼好的上游地址（不含密钥），排查 404 时直接看这行。

`LLM_EXTRA_HEADERS` 的取值规则：

- 值是 JSON 对象字符串，键是头名、值可以是字符串/数字/布尔（数字与布尔会转成字符串）
- **解析失败只打一行告警并忽略额外头**，服务照常启动，绝不因为配置写错而起不来
- 头名必须符合 RFC 7230 token；值含 CR/LF 的逐条丢弃（防头注入）；嵌套对象/数组跳过
- 额外头先写、标准头后写，所以 `Authorization` 永远以 `LLM_API_KEY` 为准，`Content-Type` 永远是 `application/json`

`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` **三项都配了**才认为 LLM 可用。缺任意一项时：

- 启动只打印一行告警，不退出（分享功能照常工作）
- `POST /api/extract` 返回 `503 {"error":"llm_unavailable"}`，**绝不返回编造的字段**
- 前端收到 503 后自动回退本地规则抽取

## 公网部署要点

默认配置是 **fail closed**：不配就等于「只对本机开放」，而不是「公开可写」。

```bash
# 反代（Caddy/Nginx）转发到 127.0.0.1:8788，服务本身不直接暴露公网
API_TOKEN=换成足够长的随机串 \
ALLOWED_ORIGINS=https://你的前端域名 \
TRUSTED_PROXIES=127.0.0.1/32 \
./bin/litmatrix-server.exe
```

- **写接口鉴权**：配了 `API_TOKEN` 就必须带 `Authorization: Bearer <token>`（`crypto/subtle` 恒定时间比较）；
  没配则只允许本机回环写入，远程来源一律 `401 unauthorized`。`GET /api/matrix/{code}` 与 `GET /api/health` 保持公开只读。
- **来源 IP**：只认 TCP `RemoteAddr`；配了 `TRUSTED_PROXIES` 且对端命中时才看 `X-Forwarded-For`，
  并取**从右往左第一个不可信 hop**（左边那串是客户端自己写的）。XFF 值截断到 64 字节，非法条目逐段丢弃。
  放在反代后面却不配 `TRUSTED_PROXIES`，后果是「所有访客共用一个限流桶」，启动日志会提示这一点。
- **分享码长度** 10 位（32^10 ≈ 1.1e15）：只读接口没有鉴权，靠长度把枚举撞库挡住。
- **落库体积** 256 KiB 硬上限，超限 `413 payload_too_large`；序列化关闭 HTML 转义，`& < >` 不再被放大成 `\u0026`。
- **日志脱敏**：分享码与幂等键只记前 4 位 + 摘要，IP 记到 /24（IPv6 记前 3 组），LLM 上游错误只记状态码与错误类型，
  响应体、请求 URL 的查询参数一律不写日志。

## 接口

### `GET /api/health`

```json
{ "ok": true, "version": "0.2.0", "llmConfigured": false, "time": 1795356757113 }
```

### `POST /api/extract`

请求 `{"text":"论文全文或摘要","title":"可选，已知题名"}`，成功返回：

```json
{
  "fields": { "title": "", "year": "", "authors": "", "researchQuestion": "",
              "method": "", "dataset": "", "metrics": "", "conclusion": "", "limitations": "" },
  "confidence": 0.78,
  "evidence": { "year": "原文里给出年份的那句话" }
}
```

行为约定：

- 要求模型输出**严格 JSON**（`response_format={"type":"json_object"}`，`temperature=0`）
- 解析失败自动重试 1 次；两次共用一个 **90 秒**总超时预算（`context.WithTimeout`）
- 容错解码：剥掉 ```` ```json ```` 代码围栏、按花括号配对截取第一个 JSON 对象
- 原文里没有的信息一律是空字符串；`evidence` 只保留白名单字段、且只针对非空字段
- 输入按 rune 截断到 16000 字符；上游返回体超过 256 KiB 直接判失败
- 上游报错 / 超时 / 两次都解析不出来 → `503 llm_unavailable`

### `POST /api/matrix`

请求 `{"papers":[{...}, ...]}`（最多 500 篇），成功 `201`：

```json
{ "code": "K7M2QDXY9F", "url": "/s/K7M2QDXY9F" }
```

> `url` 只是兜底字段：前端实际分享链接一律拼 `?s=CODE`（纯静态托管没有 SPA history 回退，`/s/CODE` 会 404）。

字段白名单：9 个数据列 + `abstract` / `sourceUrl` / `extractNote` / `id` / `source` / `updatedAt`。
未知字段丢弃、字符串 `TrimSpace` 后限长（短字段 2000、长文本 4000）、`source` 不在 `sample|pdf|manual` 内则归一为 `manual`。

### `GET /api/matrix/{code}`

成功返回 `{"code":"K7M2QDXY9F","papers":[...],"createdAt":1795356757113,"views":3}`，并带 `ETag`。
`views` 每次读取 +1；**`createdAt` 是 13 位毫秒时间戳**（`time.Now().UnixMilli()`，与库里的 `created_at` 一致），
前端按毫秒渲染，谁再把它当秒用就会显示成 58862 年。错误码：`invalid_code`(400) / `matrix_not_found`(404) / `storage_error`(500)。

分享码是 **10 位大写字母数字**，字符集剔除了易混的 `0 O 1 I`：
`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`，用 `crypto/rand` 生成，撞库重试最多 8 次（`sqlite` 唯一约束判定）。
只读的 `GET /api/matrix/{code}` 没有鉴权，所以搜索空间必须由长度提供：6 位是 32^6 ≈ 1e9（脚本一晚上能扫完），10 位是 32^10 ≈ 1.1e15。
6 位老码现在会被 `validCode` 判成 `400 invalid_code`（响应里的 `len` 字段告诉你期望长度）。

## 中间件链

顺序固定（见 `routes.go`）：

```
recoverPanic → accessLog → cors → rateLimit → jsonOnly → requireWriteAuth → bodyLimit → idempotency → mux
```

限流排在鉴权之前，带错 token 的爆破也按来源 IP 计次；鉴权排在幂等之前，未授权请求不会先把 1 MiB 请求体读进内存、也不会占住幂等键。

- **CORS**：`ALLOWED_ORIGINS=*` 时回 `*`；配了列表就精确匹配（大小写不敏感）并回显 Origin + `Vary: Origin`；
  两者都没配 = 本机模式，只放行 `localhost / 127.0.0.1 / [::1]`（任意合法端口）；`OPTIONS` 直接 204。
  `Allow-Headers` 含 `Content-Type, Idempotency-Key, Authorization, X-Requested-With`
- **限流**（固定分钟窗口）：全局 60 次/分钟，`/api/extract` 单独 10 次/分钟；`OPTIONS` 与非 `/api` 路径不计。
  key 来自 `clientIP`（默认 = `RemoteAddr`），表有条目上限 10000，超限先清过期再按活跃时间淘汰，内存有界
- **只收 JSON**：`POST/PUT/PATCH` 的 `Content-Type` 必须是 `application/json`（允许带参数），否则 `415 unsupported_media_type`
- **写接口鉴权**：见上面「公网部署要点」
- **请求体上限** 1 MiB，超限 413 `body_too_large`
- **幂等**：带 `Idempotency-Key` 的 `POST` 缓存键是 `路径|key|sha256(请求体)`，命中 2xx 缓存直接回放并加 `X-Idempotent-Replay: true`；
  同键同体并发时后来者等首个请求完成再回放；**同键换请求体 → 409 `idempotency_conflict`**（不能拿别人的响应当自己的）；
  只缓存 2xx，错误保持可重试；缓存有条数上限 2048 / 总字节上限 8 MiB，超限按插入顺序淘汰；
  in-flight 记录用 `defer` 释放，下游 panic 也不会把键永久卡住
- **JSON 解析**：未知字段拒绝；结尾粘着第二个 JSON 文档（`{...}{...}`）整体判 `400 invalid_json`，不会悄悄只吃第一条
- **panic 恢复**：500 `internal_error`，堆栈进日志不吐给客户端
- **访问日志**：`METHOD PATH 状态 耗时 大小 ip=… size=…B`，不打印任何请求头 / 请求体，密钥不落日志

## 数据与保留

表结构：

```sql
CREATE TABLE IF NOT EXISTS matrices (
  code TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0
);
```

WAL 模式、`busy_timeout=5000`、`synchronous=NORMAL`，并且**读写分离**：
写池 `SetMaxOpenConns(1)`（SQLite 的写必须串行，单连接直接避免 `SQLITE_BUSY`），读池 8 条（WAL 下读不撞写锁，
分享页的读取不再排队等写）。`views` 自增用单条 `UPDATE ... RETURNING views` 取准确值，避免「先 UPDATE 再 SELECT」在并发下读到别人的计数。
所有查询都带 `context`，客户端断开或请求超时会立刻释放连接。
每 6 小时清理一次 90 天前的分享（`pruneLoop`），删掉过期数据同时控制文件体积。

## 测试

```bash
cd server
go test ./... -count=1 -v
```

覆盖：JSON 容错解码（含代码围栏、脏 confidence、非法 evidence）、分享码字符集与去重、字段白名单、
序列化往返、健康检查、未配 LLM 时的 503 降级、假 LLM 上游的「解析失败重试一次」、上游故障 → 503、
矩阵保存/读取往返 + views 累加 + 各种 400/404、幂等（断言库里只有 1 行）、1MB 上限、限流、CORS、
panic 恢复，以及真实临时端口上的优雅关闭。

`security_test.go` 是本轮加固的回归面，按审计条目对齐：

- 写接口：未配 `API_TOKEN` 时本机 201 / 远程 401（含伪造 XFF 成 127.0.0.1）、只读接口对远程仍公开；
  配了 token 后缺 / 错 / 前缀相同但更长的 token 全 401，`bearer` 小写与远程正确 token 201
- `Content-Type` 非 JSON → 415；拖尾第二个 JSON 文档 → 400（结尾换行仍合法）
- `updatedAt` 超 int64 / 负数 / 带小数 / 对象，`year` 5 位纯数字 / 越界 / 过长 → 400
- `sourceUrl` 的 `javascript:`、`java\tscript:`（控制字符绕法）、`data:`、`file:`、`//host`、带凭据的 URL → 拒
- 分享码长度 10、字符集、6 位老码判 400、3000 次生成无碰撞
- HTML 转义关闭（`& < >` 原样回读）与 256 KiB 落库上限 → 413 且不落库
- 幂等：12 个并发同键只出一个码且只落 1 行；同键换 body → 409 且不落库、不泄露原码；
  500 / panic 的响应不进缓存，in-flight 必须清零；条数与总字节上限、`order`/`claims` 同步收缩
- 来源解析：`clientIP` 的 10 组 hop 用例、超长 XFF 截断、`TRUSTED_PROXIES` 解析（含裸 IP 补 /32、/128 与非法条目丢弃）
- 限流：伪造 XFF 换不来配额；配了可信代理后不同客户端各自有桶；map 条目上限；清理用 `time.Duration`（旧 bug 是 300 分钟才清）
- 日志脱敏：完整分享码 / 幂等键不出现在日志里，IP 记 /24，LLM 上游错误的 message、URL 查询参数既不进响应也不进日志
- 优雅关闭：在途请求卡住时超过宽限期强制断连并返回 nil；读写池容量 1 / 8 用 `Conn()` 实测

## 前端怎么连

前端读 `VITE_API_BASE`（开发默认 `http://127.0.0.1:8788`，见 `app/.env.example`）。
生产构建没配 `VITE_API_BASE` 时前端**不会**回退到 localhost，而是把「AI 增强抽取」「保存并分享」标记为未配置后端并禁用。

### 写入鉴权和前端的取舍（重要）

前端目前**不带** `Authorization` 头，所以：

| `API_TOKEN` | 本机（开发） | 公网访客（前端静态站） |
| --- | --- | --- |
| 未配置（默认） | 正常写入 | `401 unauthorized` —— 有意的 fail closed：没配令牌就等于「只允许本机写」 |
| 已配置 | 必须带 token，否则 401 | 必须带 token，否则 401 |

要对外开放分享，二选一：

1. **反向代理注入令牌**（推荐，密钥不进浏览器）：反代剥掉客户端自带的 `Authorization`，再补上
   `ProxySetHeader Authorization "Bearer $API_TOKEN"`；同时按访客真实 IP 做一层限流。
   这种情况下 `TRUSTED_PROXIES` 要写成反代所在的网段（如 `127.0.0.1/32`）。
2. **前端带一个公开共享 token**（`VITE_API_TOKEN`，会出现在打包产物里）：只能抬高脚本小子的门槛，
   不是真正的访问控制；配合 `ALLOWED_ORIGINS` 精确白名单 + 限流使用。

如果只需要「本机跑、不对外」，什么都不用配：默认 `HOST=127.0.0.1` + 未配 `API_TOKEN` 已经把这扇门关上了。
