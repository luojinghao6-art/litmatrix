# 源码快照清单（SNAPSHOT-MANIFEST）

- 包文件：`release/LitMatrix-源码快照-2026-11-28-v5.1.zip`（v5.1，最新；v5 的 `release/LitMatrix-源码快照-2026-11-28.zip` 保留未覆盖）
- 文件大小：2,480,383 字节（约 2.37 MB）
- SHA-256：`af17a5e49add1d53c00444f8c006fd5baa17e8d762ea897af063baa0b1f46e1a`（另存于同目录 `.zip.sha256`）
- 打包时间：2026-11-28 16:05:50（本机时间，东八区）
- 打包方式：Python 3.13 `zipfile`，ZIP_DEFLATED（压缩级别 9），非 ASCII 文件名写入 UTF-8 并置位 general purpose bit 11
- 包内根目录：`LitMatrix-source/`
- 顶层目录/文件：`LitMatrix-source/app/`、`LitMatrix-source/server/`、20 个根级 Markdown（`README.md`、`PRD.md`、`审计汇总-10方.md`、`修复清单-第二批.md`、`评审汇总.md`、`帖子草稿.md`、14 份工单）
- 文件总数：**98**（不含目录项；v5 为 94，v4 为 73）

## v5.1 修订说明（相对 v5）

1. **详情「抽取方式」按来源显示**（工单11）：`components/DetailPanel.tsx` 新增单处判断 `extractModeLabel`，按优先级 AI 增强抽取 → 人工整理样例（sample）→ 手动录入（manual）→ 本地规则 / PDF 解析（pdf），解决内置样例显示「本地规则 / PDF 解析」与下方「人工整理数据」自相矛盾的问题；AI 主色徽标样式保留。
2. **卡片第三枚徽标条件放宽**（工单11）：`components/PaperCards.tsx` 引入 `safeExternalUrl`，「可核对原文」显示条件由仅 `extractNote` 改为 `extractNote || safeExternalUrl(sourceUrl)`，8 篇内置样例（arXiv 链接、无 extractNote）恢复三枚徽标「内置样例 / 字段完整 / 可核对原文」。
3. **发布 v5.1**（工单12）：构建后发布到既有站点，`app/DEPLOY-记录.md` 新增 v5.1 记录；主包 `index-Ccnjf7pR.js` 200.37 kB（gzip 66.14 kB），CSS 未变。
4. **新增自测脚本** `app/scripts/verify-ticket11.mts`（三枚徽标 / 抽取方式文案 / 390 无溢出，4/4 通过）。

### 与 v5 的文件差异

- **新增 4 个**：`app/scripts/verify-ticket11.mts`、`工单11-…抽取方式与徽标条件.md`、`工单12-…发布v5.1.md`、`工单13-…快照v5.1.md`（工单11/12/13 三份 md + 工单11 自测脚本）。
- **删除 0 个**。
- **内容变更 8 个**：`app/src/components/DetailPanel.tsx`、`app/src/components/PaperCards.tsx`、`app/DEPLOY-记录.md`、`app/.文献矩阵 LitMatrix.qoder.site`（发布 v5.1 后的 ID）、`帖子草稿.md`（用户更新）、`app/scripts/shots/v5/01-home-desktop.png`、`02-home-mobile.png`、`03-detail-desktop.png`（重新截取）。
- `server/*.go`、`app/src/samples.ts` 等其余文件与 v5 逐字节一致。

> 自引用说明：`帖子草稿.md` 在包内且写有快照 zip 的 SHA-256，哈希无法自我包含，包内仍为上一版值；本版新哈希见本清单与 `.zip.sha256`，由用户回填。

## 包含内容

| 路径 | 说明 |
| --- | --- |
| `app/src/**` | 前端全部源码（29 个文件，含 `components/`、`hooks/`） |
| `app/package.json`、`app/package-lock.json` | 依赖清单（锁定版本） |
| `app/index.html`、`app/tsconfig.json`、`app/vite.config.ts` | 构建配置 |
| `app/scripts/**` | 联调与自测脚本 7 个（`mock-llm.mjs`、`verify-*.mts`）+ 截图 18 张（根级自测 3 张 + `qoder-process/` 7 张 + `v5/` 8 张） |
| `app/docs/Qoder-开发过程.md` | 开发过程记录 |
| `app/DEPLOY-记录.md` | Qoder Sites 部署记录（已含 2026-11-28 v5.1 记录） |
| `app/.文献矩阵 LitMatrix.qoder.site` | 站点描述文件（仅含站点名、发布 ID、首页 base64 与哈希，无密钥） |
| `server/*.go`、`server/go.mod`、`server/go.sum`、`server/README.md`、`server/.env.example` | 后端源码、依赖、文档与占位配置示例（16 个文件） |
| 根级 20 个 Markdown | README、PRD、十方审计汇总、修复清单、评审汇总、帖子草稿、14 份工单 |

## 排除项（明确不打包）

- `node_modules/`、`app/dist/`、`server/bin/`、`server/server.exe`
- 运行期数据：`server/data.db`、`server/data.db-shm`、`server/data.db-wal`、`server/g2.json`、`server/test-data/`
- 环境与密钥：`server/.env`、`app/.env`、`app/.env.local`、`app/.env.example`（`server/.env.example` 为纯占位示例，按 README 需要入包）
- 日志：`*.log`（如 `app/preview4174.log`、`server/perf8789.log`）
- 自测截图 `app/scripts/shots/redo/`（4 张，未入包）
- `release/` 自身、打包临时目录 `_stage_v51/`、`_verify_v51/` 与打包脚本
- `proxy/`（当前为空目录，不属于交付源码）

## 密钥检查（准确表述）

- **未发现真实密钥**：包内没有 `server/.env` / `app/.env*`，没有可用的 API Key、Token 或凭据。
- `server/.env.example` 的 `LLM_API_KEY=`、`API_TOKEN=` 均为空值；`server/README.md` 的 `API_TOKEN=换成足够长的随机串` 是文档占位示例。
- 扫描结果：`sk-…` 形式密钥 0 命中；`LLM_API_KEY=` / `VITE_API_TOKEN=` 赋真实值 0 命中；`API_TOKEN` 仅出现在文档、注释与脚本断言的变量名中。

## 工具版本

- Node.js：v24.22.1；Python（仅用于打/验 zip）：3.13.14；Go 本轮未执行（后端未改动）

## 构建与测试结果（工单11～13 期间实测）

- `npx tsc --noEmit`：0 报错
- `npm run build`（工单12）：成功，`✓ built in 1.02s`；主包 `index-Ccnjf7pR.js` 200.37 kB（gzip 66.14 kB），`index-W7WEeNdf.css` 34.10 kB（gzip 7.41 kB）
- 无头浏览器自测（`app/scripts/verify-ticket11.mts`，1440×900 + 390×844）：4/4 通过——首张卡三枚徽标、详情「人工整理样例」、390 无横向溢出、无控制台报错
- 后端：本轮未改动，未重跑 Go 测试（v3 记录为 43 PASS / 0 FAIL）

## 线上部署（2026-11-28 16:03，v5.1）

| 项 | 值 |
| --- | --- |
| 站点 URL | https://litmatrix-f153fs1tfng.qoder.zone |
| actionId | `63cfce01-e561-4a09-b215-71a9d312d51d` |
| deploymentId | `01a2212d-138e-7d1f-be90-aab310823ce9` |
| releaseId | `01a2212d-4540-7e2c-8c29-feecb233b8f8` |
| artifactSha256 | `9b023619f026ef97c6eb6c9311f5530596b093b5dcbe8d371dc6c1c572eb19be` |
| 上一版（回滚参照） | deploymentId `01a21fcf-667c-7eca-a030-05232de13d77`，releaseId `01a21fcf-c235-73b6-81b0-ae86455e8e24` |
| 线上资源校验 | `/assets/index-Ccnjf7pR.js`（sha256 `6f4970e14d326dff74a728b2658ab0073683a0dd0520f4c39439d1ba392e26b2`）、`/assets/index-W7WEeNdf.css`（sha256 `4da25e2c66afbef0f3f77b1fdf0aeda2d54971c015c530c62a936d8ddd107593`）与本地 dist 逐字节一致；index.html 仅差平台注入的「Made with Qoder」水印脚本（线上 `b07ee19c…bedb` / 本地与描述符 `cd327ccd…8eff`） |
| 线上自查 | 首页 200；引用资源名与本地 dist 一致且均可拉取；访问策略 public |

## 包完整性验证（v5.1 打包后立即执行）

1. Python `zipfile` 重新解压 → 成功，**98 个文件**。
2. 解压结果与暂存目录 `_stage_v51/LitMatrix-source` 逐文件对比 → **98/98 全一致，0 差异，无多余条目**。
3. CRC 全量校验 `testzip()` → `None`（全部通过）。
4. 中文文件名均带 UTF-8 标志位（bit 11）。
5. 排除项复查：`node_modules` / `dist` / `bin` / `test-data` / `*.env` / `*.db*` / `*.log` / `*.exe` → **0 命中**。
6. 密钥复查：`sk-…` 0 命中；`LLM_API_KEY=`、`VITE_API_TOKEN=` 赋真实值 0 命中；`API_TOKEN=` 仅 README 占位。
7. 截图：18 张随包（根级 3 + `qoder-process/` 7 + `v5/` 8）；`redo/` 未入包。
8. `release/` 与暂存/校验临时目录、打包脚本未入包。

验证结论：**通过**。

## 历史版本

| 版本 | 文件 | 文件数 | 字节数 | SHA-256 |
| --- | --- | --- | --- | --- |
| v5 | `LitMatrix-源码快照-2026-11-28.zip` | 94 | 2,465,383 | `74166fdc0d60932400d688d2f0a082b5d5e9efee5bff2274d25e6519e2f11ed1` |
| v4 | `LitMatrix-源码快照-2026-11-26.zip` | 73 | 1,711,635 | `6bfad901a14b1a1468b9780e9b119517603cbc14b2faa02c8e505c2f8fce0d49` |
