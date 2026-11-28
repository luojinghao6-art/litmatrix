# Qoder 开发过程记录

本文件记录文献矩阵 LitMatrix 从零搭建到上线部署的真实过程，只写实际发生并留痕的事项；数字均来自当次构建、测试或平台返回。

- 项目：文献矩阵 LitMatrix（前端 `app/`，后端 `server/`）
- 线上地址：https://litmatrix-f153fs1tfng.qoder.zone （Qoder Sites，访问策略 public）
- 分工：**代码修改、构建、测试、打包、部署、文档初稿全部由 Qoder 编码代理执行**；**Claude 只做评审与验收**（提出审计意见、逐条核对修改结果、验收部署与产物）。

---

## 2026-11-22 · 从零搭前端

- 技术栈：React 18 + TypeScript + Vite + Tailwind CSS（v4 插件），纯静态、默认纯本地。
- 功能：9 列文献矩阵表（题目/年份/作者/研究问题/方法/数据集/指标/结论/局限），行内点击即改、自动存 localStorage；2–3 篇并排对比视图；CSV（带 BOM、防公式注入）/ Markdown / BibTeX 三种导出；移动端卡片视图；PDF 拖拽与选择解析（pdf.js 动态加载，本地完成、不上传）。
- 内置 8 篇样例（视觉 Transformer 在医学影像分割中的真实论文，元数据整理自公开摘要，`sourceUrl` 指向 arXiv 可回溯）。

## 2026-11-22 · 加 Go 后端、AI 抽取与分享

- 后端：Go 1.26 标准库 `net/http` + `modernc.org/sqlite`（纯 Go 驱动，CGO_ENABLED=0），SQLite 落库。
- 接口：`POST /api/extract`（OpenAI 兼容 LLM 抽取，90 秒硬超时、返回字段与依据原句）、`POST /api/matrix`（保存并生成分享码，支持 `Idempotency-Key`）、`GET /api/matrix/{code}`（公开只读分享页数据）。
- 前端：AI 增强开关（默认关闭，失败自动回退本地规则并提示）、保存并分享弹窗、只读分享页（导出 CSV / Markdown / BibTeX）。
- 期间用 mock LLM（`app/scripts/mock-llm.mjs`）做本地联调，验证日期渲染、AI 失败提示条与 5 分钟冷却。

## 2026-11-25 · 十方审计后端 15 条加固

按「能安全部署公网」的目标逐条加固，只改 `server/`：

1. 写接口 Bearer 鉴权（`API_TOKEN`），未配置时只放行 127.0.0.1，远程写一律 401；`GET` 分享页保持公开只读。
2. 默认监听 `127.0.0.1:8788`，公网由反向代理转发。
3. IP 解析只用 RemoteAddr；`TRUSTED_PROXIES` 命中可信代理才解析 `X-Forwarded-For`，取最右侧不可信 hop，头部截断 64 字节并校验。
4. CORS 无默认 `*`：未配置只允许 localhost/127.0.0.1；强制 `Content-Type: application/json`，否则 415。
5. 修限流清理周期单位 bug（分钟 vs 秒）；限流 map 上限 10000，超限按最久未用淘汰。
6. 幂等键绑定请求体哈希（`path|key|sha256(body)`），同键不同体返回 409；条数与字节上限；in-flight 异常也释放。
7. 分享码 6 位 → 10 位（字符集 32，去 0/O/1/I）。
8. `json.Encoder.SetEscapeHTML(false)`；落库前 256KB 硬上限，超出 413。
9. 拒绝拖尾 JSON（第二次 `Decode` 用 `json.RawMessage` 判定）。
10. `updatedAt` 浮点转 int64 范围检查、`year` 校验。
11. `sourceUrl` 仅允许 http/https 或相对路径。
12. SQLite 读写分离：读池 8 / 写池 1，views 用 `UPDATE ... RETURNING`，查询带 Context。
13. 优雅关闭：超时强制 `Close` 后正常返回（不 Fatalf）；二次信号立即关闭。
14. 日志脱敏：分享码/幂等键只记前缀，IP 截断，LLM 上游错误只记状态码与错误类型。
15. 新增 `security_test.go`（鉴权、XFF 伪造、拖尾 JSON、数值溢出、分享码长度、并发幂等同键、缓存上限、限流清理、日志脱敏、关闭超时等）。

结果：`gofmt -l .` 无输出、`go vet ./...` 通过、`go test -count=1 ./...` **43 PASS / 0 FAIL**（当前复核同样 43/0）。注：环境无 cgo 工具链，未跑 `-race`。

同时后端 `server/.env` 接入 LLM：`LLM_BASE_URL=https://opencode.ai/zen/go/v1`（OpenCode Zen 接口，代码自动补 `/chat/completions`），`LLM_MODEL=deepseek-v4.1-flash`（DeepSeek V4.1 Flash），并用 `LLM_EXTRA_HEADERS` 传入 `{"x-opencode-session":"litmatrix-local"}`；密钥只进请求头，不写日志。

> 注意区分：**8798 端口是 Qoder CN 客户端自己的 BYOK 本地代理**，服务于客户端的模型调用，与后端 `server/` 无关；后端是直连 OpenCode Zen 的，不经过 8798。

## 2026-11-25 · 前端两批修复

**配套后端鉴权与 10 位码**：`VITE_API_TOKEN` 可选注入（写接口带 `Authorization: Bearer`，GET 分享页永不带）；清理 6 位码与 `/s/` 残留，分享链接统一为 `?s=CODE`。

**第一批 9 条**（含 17 项无头交互自测，全部通过）：

1. 添加弹窗上传区文案按 AI 开关动态变化（开启时写明「文本（前 6 页）会发送到后端、PDF 本身不上传」）。
2. `cancelledRef`：关闭/卸载后每个 await 返回都不再入库，关闭真正 abort 在途请求。
3. `submitting` 防双击，在途时「录入矩阵」禁用。
4. 批量 AI 共享一个 `AbortController` 与总预算；加「跳过 AI，直接本地填」。
5. `await import('../parsePdf')` 包 try/catch，失败提示「解析模块加载失败，请刷新页面」。
6. 保存中禁止 Esc/遮罩/✕ 关闭；幂等键改为「内容哈希 + 标签页会话」，同内容重开复用同一键。
7. 分享文案改为「会上传 9 个字段和内部 id，不含 PDF 文件」。
8. 分享页补 BibTeX 导出。
9. `#root` 放纯 HTML/CSS 首屏骨架（含 `noscript` 提示），弱网或禁用 JS 不白屏。

**第二批 3 条**：

1. 修 AI 预算冲突：单篇给满 100 秒（与单请求 100s / 后端 90s 对齐），整批窗口 `min(600s, 100s + (n-1)×20s)`，窗口只决定还发不发新请求；保留「跳过 AI」与 AbortController。
2. 后端宽限期 10s → 100s（大于 LLM 90s 硬超时），并支持 `SHUTDOWN_GRACE_SECONDS` 覆盖；测试里调小 `shutdownGrace` 的机制保留。
3. 新增 `useMediaQuery('(min-width: 768px)')`，桌面只挂 `MatrixTable`、移动端只挂 `MobileCards`（初始值同步取，不闪）；浏览器实测 1280 宽只有表格、390 宽只有卡片、跨断点缩放自动切换。

另有安全小修：新增 `src/url.ts` 的 `safeExternalUrl`，详情抽屉只把 http/https 或单斜杠相对路径渲染为链接（`javascript:`/`data:`/`file:`/反斜杠绕过一律不渲染），并加 `rel="noopener noreferrer"`。

复核：`npx tsc --noEmit` 0 报错、`npm run build` 0 报错。

## 2026-11-25 22:13 · Qoder Sites 部署

| 项 | 值 |
| --- | --- |
| 站点 | 文献矩阵 LitMatrix（public） |
| 公网 URL | https://litmatrix-f153fs1tfng.qoder.zone |
| actionId | `b3d81c6e-4f2a-49d7-9a15-7c0e2f6b8d41` |
| deploymentId | `01a2130c-d7b7-7970-a6c4-f4cf7b4c2d10` |
| releaseId | `01a2130d-1ce8-7e3f-b049-80568622993f` |
| artifactSha256 | `e2b824b2ee6f9e4818c0ef674b444acf8fa2ed64a111301d061a8d62cd64d2d2` |

线上校验：首页 200；`/assets/index-D9u_VAIP.js`（200，190970 字节）与 `/assets/index-CZJsNHTZ.css` 的 sha256 均与本地 `dist` 逐字节相同。详细记录见 `app/DEPLOY-记录.md`。

说明：Sites 要求 `projectRoot` 位于当前会话工作目录内，本项目目录在会话目录之外会被拒绝，因此发布时在会话目录内用「`app/dist` 完整副本」作为 projectRoot（源码未复制、未改动业务代码），发布后已把更新过的站点描述文件同步回项目。

## 使用的模型

- AI 抽取（后端）：`deepseek-v4.1-flash`（DeepSeek V4.1 Flash），后端直连 `https://opencode.ai/zen/go/v1`（OpenCode Zen），
  由 `LLM_EXTRA_HEADERS` 附加 `x-opencode-session` 请求头，密钥走 `LLM_API_KEY`，只进请求头不写日志。
- 本地 8798 是 Qoder CN 客户端的 BYOK 本地代理（客户端侧使用），**不是**后端的依赖，两者不要混为一谈。
- 编码代理：Qoder（本文件与全部代码修改、构建、测试、部署均在其会话中完成）。

## 分工小结

| 环节 | Qoder（编码代理） | Claude（验收方） |
| --- | --- | --- |
| 需求与审计意见 | 接受并逐条落实 | 提出十方审计条目、给出修复清单 |
| 代码修改 | 全部代码与文档 | 不直接改代码 |
| 构建与测试 | `tsc` / `vite build` / `go vet` / `go test` / 无头浏览器自测 | 核对结果是否符合验收标准 |
| 部署 | prepare → publish → curl 校验 → 写部署记录 | 验收线上地址与资源一致性 |
| 打包 | 生成源码快照、sha256、manifest | 验收包与清单 |
