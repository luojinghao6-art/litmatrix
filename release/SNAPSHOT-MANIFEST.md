# 源码快照清单（SNAPSHOT-MANIFEST）

- 包文件：`release/LitMatrix-源码快照-2026-11-28.zip`（v5，覆盖 v1～v4）
- 文件大小：2,465,383 字节（约 2.35 MB）
- SHA-256：`74166fdc0d60932400d688d2f0a082b5d5e9efee5bff2274d25e6519e2f11ed1`（另存于同目录 `.zip.sha256`）
- 打包时间：2026-11-28 14:45:47（本机时间，东八区）
- 打包方式：Python 3.13 `zipfile`，ZIP_DEFLATED（压缩级别 9），非 ASCII 文件名写入 UTF-8 并置位 general purpose bit 11
- 包内根目录：`LitMatrix-source/`
- 顶层目录/文件：`LitMatrix-source/app/`、`LitMatrix-source/server/`、17 个根级 Markdown（`README.md`、`PRD.md`、`审计汇总-10方.md`、`修复清单-第二批.md`、`评审汇总.md`、`帖子草稿.md`、11 份工单）
- 文件总数：**94**（不含目录项；v4 为 73）

## v5 修订说明（相对 v4）

1. **首屏价值主张 + 卡片主角**（工单7）：`App.tsx` 新增主张区（标题 / 副标题 / 三步流程 / 「N 篇论文 · M 篇字段完整」动态统计、空状态引导添加）；`components/PaperCards.tsx` 重做为「题目—年份·数据集—指标与结果—局限—来源/完整度/可核对原文徽标」层级，空状态带「＋ 添加第一篇论文」主按钮。
2. **详情证据区 + 对比页**（工单8）：`components/DetailPanel.tsx` 新增「来源与依据」只读区（来源徽标、经 `safeExternalUrl` 过滤的原文链接、默认 6 行可展开的抽取依据、300 字折叠摘要、抽取方式与 AI 徽标）；`types.ts` 新增可选字段 `extractMode?: 'rule' | 'ai'`，`enhance.ts` 在 AI 成功后写入 `'ai'`，`storage.ts` 的 `coercePaper` 白名单解析该字段（否则重载后丢失）；`components/CompareView.tsx` 重做：信息条「N 篇论文 · 9 个维度」、两行表头、指标行强调、表头 sticky top、首列 sticky 左、空值统一 `—`。
3. **证据文案与完整度判定小修**（工单8b）：`DetailPanel.tsx` 的「抽取依据」为空文案按来源区分（样例 / 手动 / PDF）；`PaperCards.tsx` 导出共用判断 `isBlankValue`（trim 空或仅 `- — –`）与 `missingCount`，`App.tsx` 的 `completeCount` 复用同一规则。
4. **发布 v5**（工单9）：重新构建并发布到既有站点，`app/DEPLOY-记录.md` 回填 v5 记录（见下方「线上部署」）。
5. **新增根级 README.md**（中文）：一句话介绍、线上地址、技术栈、目录结构、本地运行（前端 `npm ci && npm run dev`；后端 `cp .env.example` 后填 `LLM_*`、`go test ./...`、`go run`）、测试与浏览器回归脚本位置、比赛声明。不包含 license 文件。
6. **新增 `server/.env.example`**：只含占位值（`LLM_*`、`API_TOKEN` 留空），供 README 的 `cp .env.example` 步骤使用；无任何真实密钥。
7. **纳入工单文件与过程截图**：根级 11 份 `工单*.md`、`app/scripts/shots/qoder-process/`（7 张）、`app/scripts/shots/v5/`（8 张）。

### 与 v4 的文件差异

- **新增 21 个**：`README.md`、`server/.env.example`、`shots/v5/` 8 张截图、11 份工单 Markdown。
- **删除 0 个**。
- **内容变更 9 个**：`app/src/App.tsx`、`app/src/components/PaperCards.tsx`、`app/src/components/DetailPanel.tsx`、`app/src/components/CompareView.tsx`、`app/src/types.ts`、`app/src/enhance.ts`、`app/src/storage.ts`、`app/DEPLOY-记录.md`、`帖子草稿.md`（用户自行更新，包内原样）。
- `server/*.go`、`app/src/samples.ts` 等其余文件与 v4 逐字节一致。

> 自引用说明：`帖子草稿.md` 本身在包内，且其中写有快照 zip 的 SHA-256。哈希无法自我包含，因此**包内这份帖子的哈希行仍是 v4 的值**；本次新哈希见本清单与 `.zip.sha256`，由用户回填帖子。

## 包含内容

| 路径 | 说明 |
| --- | --- |
| `app/src/**` | 前端全部源码（29 个文件，含 `components/`、`hooks/`） |
| `app/package.json`、`app/package-lock.json` | 依赖清单（锁定版本） |
| `app/index.html`、`app/tsconfig.json`、`app/vite.config.ts` | 构建配置 |
| `app/scripts/**` | 联调与自测脚本 6 个（`mock-llm.mjs`、`verify-*.mts`）+ 截图 18 张（根级自测 3 张 + `qoder-process/` 7 张 + `v5/` 8 张） |
| `app/docs/Qoder-开发过程.md` | 开发过程记录 |
| `app/DEPLOY-记录.md` | Qoder Sites 部署记录（已含 2026-11-28 v5 记录） |
| `app/.文献矩阵 LitMatrix.qoder.site` | 站点描述文件（仅含站点名、发布 ID、首页 base64 与哈希，无密钥） |
| `server/*.go`、`server/go.mod`、`server/go.sum`、`server/README.md`、`server/.env.example` | 后端源码、依赖、文档与占位配置示例（16 个文件） |
| 根级 17 个 Markdown | README、PRD、十方审计汇总、修复清单、评审汇总、帖子草稿、11 份工单 |

## 排除项（明确不打包）

- `node_modules/`、`app/dist/`、`server/bin/`、`server/server.exe`
- 运行期数据：`server/data.db`、`server/data.db-shm`、`server/data.db-wal`、`server/g2.json`、`server/test-data/`
- 环境与密钥：`server/.env`、`app/.env`、`app/.env.local`、`app/.env.example`（`server/.env.example` 为纯占位示例，按 README 需要入包）
- 日志：`*.log`（如 `app/preview4174.log`、`server/perf8789.log`）
- 自测截图 `app/scripts/shots/redo/`（4 张，未入包）
- `release/` 自身、打包临时目录 `_stage_v5/`、`_verify_v5/` 与打包脚本
- `proxy/`（当前为空目录，不属于交付源码）

## 密钥检查（准确表述）

- **未发现真实密钥**：包内没有 `server/.env` / `app/.env*`，没有可用的 API Key、Token 或凭据。
- `server/.env.example` 的 `LLM_API_KEY=`、`API_TOKEN=` 均为空值；`server/README.md` 的 `API_TOKEN=换成足够长的随机串` 是文档占位示例。
- 扫描结果：`sk-…` 形式密钥 0 命中；`LLM_API_KEY=` / `VITE_API_TOKEN=` 赋真实值 0 命中；`API_TOKEN` 仅出现在文档、注释与脚本断言的变量名中。

## 工具版本

- Node.js：v24.22.1；Python（仅用于打/验 zip）：3.13.14；Go 本轮未执行（后端未改动）

## 构建与测试结果（2026-11-28 工单7～9 期间实测）

- `npx tsc --noEmit`：0 报错（工单7、8、8b 完成后分别通过）
- `npm run build`（工单9）：成功，`✓ built in 1.22s`；主包 `index-chcuhYo6.js` 200.22 kB（gzip 66.10 kB），`index-W7WEeNdf.css` 34.10 kB（gzip 7.41 kB）
- 浏览器交互自测：`app/scripts/verify-*.mts`（Puppeteer）覆盖首屏主张、卡片、详情编辑保存、证据区、对比页、导出、移动端 375/390 布局；过程截图见 `app/scripts/shots/v5/`
- 后端：本轮未改动，未重跑 Go 测试（v3 记录为 43 PASS / 0 FAIL：12 个端到端 + 24 个安全 + 7 个 server/storage）

## 线上部署（2026-11-28 09:41，同一份前端构建产物）

| 项 | 值 |
| --- | --- |
| 站点 URL | https://litmatrix-f153fs1tfng.qoder.zone |
| actionId | `f4b72bd5-3cf8-43c6-a2ad-c1edbab4fcb7` |
| deploymentId | `01a21fcf-667c-7eca-a030-05232de13d77` |
| releaseId | `01a21fcf-c235-73b6-81b0-ae86455e8e24` |
| artifactSha256 | `6ce9004ebb00801913cf7ee45c2a36d1d5f4d9378bef0f871d94e1b5419e5fe0` |
| 上一版（回滚参照） | deploymentId `01a21851-2874-7045-b65f-ce2ee1fb6987`，releaseId `01a21851-58ee-7754-8c97-62b44d5f80e7` |
| 线上资源校验 | `/assets/index-chcuhYo6.js`（sha256 `c90d3f05e755f90d3ac3ddfa6c5672ef0f4b8898401e1c127eae871f1a067aed`）、`/assets/index-W7WEeNdf.css`（sha256 `4da25e2c66afbef0f3f77b1fdf0aeda2d54971c015c530c62a936d8ddd107593`）与本地 dist 逐字节一致；index.html 因平台在 `</body>` 前注入「Made with Qoder」水印脚本，线上 sha256 为 `77ed8ce75404575a6846b813aaafc578c0ad166b7b31bca1f7ea581dc59cd671`，本地/描述符为 `55b01727cc48264fa147d97c0958baf08b5a845cbea73c9d24e2eef88412eeac` |
| 线上自查 | 首页 200；默认卡片视图 8 篇；点卡片打开详情；无控制台报错；AI 与分享入口纯静态下置灰无报错 |

## 包完整性验证（v5 打包后立即执行）

1. Python `zipfile` 重新解压 → 成功，**94 个文件**。
2. 解压结果与打包暂存目录 `_stage_v5/LitMatrix-source` 逐文件对比 → **94/94 全一致，0 差异，无多余条目**。
3. CRC 全量校验 `testzip()` → `None`（全部通过）。
4. 中文文件名（`帖子草稿.md`、`.文献矩阵 LitMatrix.qoder.site`、工单与截图目录）均带 UTF-8 标志位（bit 11）。
5. 排除项复查：`node_modules` / `dist` / `bin` / `test-data` / `*.env` / `*.db*` / `*.log` / `*.exe` → **0 命中**。
6. 密钥复查：`sk-…` 0 命中；`LLM_API_KEY=`、`VITE_API_TOKEN=` 赋真实值 0 命中；`API_TOKEN=` 仅 README 占位。
7. 截图：18 张随包（根级 3 + `qoder-process/` 7 + `v5/` 8）；`redo/` 未入包。

验证结论：**通过**。
