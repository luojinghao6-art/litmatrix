# LitMatrix 文献矩阵

把论文 PDF 变成可编辑、可对比、可导出的研究矩阵。

在线体验：https://litmatrix-f153fs1tfng.qoder.zone

## 技术栈

- 前端：Vite + React + TypeScript + Tailwind CSS
- PDF 解析：pdf.js（浏览器内解析，文件不上传）
- 可选本地后端：Go 标准库 `net/http` + 纯 Go SQLite（无 cgo），用于 AI 增强抽取与分享码存储；未配置后端时前端纯静态运行，AI 与分享入口自动禁用

## 目录结构

```
.
├── app/                    # 前端（Vite + React + TS）
│   ├── src/                # 源码：卡片列表、详情面板、对比页、表格视图、解析与导出
│   ├── scripts/            # 联调与浏览器回归脚本、过程截图
│   ├── docs/               # 开发过程记录
│   └── DEPLOY-记录.md      # Qoder Sites 发布记录（action / deployment / release 与哈希）
├── server/                 # 可选 Go 后端（net/http + SQLite，AI 抽取与分享）
├── *.md                    # README、PRD、审计 / 评审 / 工单与帖子草稿
└── release/                # 源码快照 zip、SHA-256 与清单（不含构建产物）
```

## 本地运行

前端：

```bash
cd app
npm ci
npm run dev
```

后端（可选）：

```bash
cd server
cp .env.example .env     # 按需填写 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
go test ./...
go run .
```

不配置后端也能完整体验本地矩阵功能：PDF 由浏览器解析，数据只存在本机 `localStorage`。

## 测试与验收

- 后端：43 个 Go 测试（12 个端到端 + 24 个安全 + 7 个 server/storage），`go test ./...`
- 前端：`cd app && npx tsc --noEmit && npm run build`
- 浏览器回归：`app/scripts/verify-*.mts`（Puppeteer 交互自测，覆盖首屏、卡片、详情编辑保存、对比页、导出、移动端布局）

## 比赛声明

2026 Qoder 高校创造力大赛 StudyHack 赛道参赛作品。代码由 Qoder 编码代理编写，作者负责需求、评审与验收。
