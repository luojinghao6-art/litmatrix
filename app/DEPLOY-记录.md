# 部署记录

## 2026-11-28 16:03（本地时间）· 发布 v5.1（工单11 两处可信度小修）

### 构建

| 项 | 值 |
| --- | --- |
| 命令 | `cd app && npm run build` |
| 结果 | 退出码 0，`✓ built in 1.02s`，无报错 |
| 主包 | `index-Ccnjf7pR.js` 200.37 kB（gzip 66.14 kB） |
| 样式 | `index-W7WEeNdf.css` 34.10 kB（gzip 7.41 kB，与 v5 相同） |

### 发布方式

- 复用会话工作目录内暂存 `litmatrix-deploy/dist`：先删除旧 dist，再放入 `app/dist` 完整副本（`diff -r` 一致），不含源码
- `projectRoot` = 会话根目录，`webDirectory` = `litmatrix-deploy/dist`，`spa: true`，复用既有 projectId / siteId，访问策略保持 `public`

### 发布结果

| 项 | 值 |
| --- | --- |
| actionId | `63cfce01-e561-4a09-b215-71a9d312d51d` |
| deploymentId | `01a2212d-138e-7d1f-be90-aab310823ce9` |
| releaseId | `01a2212d-4540-7e2c-8c29-feecb233b8f8` |
| artifactSha256 | `9b023619f026ef97c6eb6c9311f5530596b093b5dcbe8d371dc6c1c572eb19be` |
| indexSha256（index.html） | `cd327ccdf2816281b28462e87e1a5d064a0ca836dec090aad90015d7d73b8eff` |
| 公网 URL | https://litmatrix-f153fs1tfng.qoder.zone |
| 发布状态 | `published: true`，`readiness: publication_completed`，无 blockers |

上一版（回滚参照）：deploymentId `01a21fcf-667c-7eca-a030-05232de13d77`，releaseId `01a21fcf-c235-73b6-81b0-ae86455e8e24`。

### 线上资源（与本地 dist 逐字节一致）

- `/assets/index-Ccnjf7pR.js`（HTTP 200，sha256 `6f4970e14d326dff74a728b2658ab0073683a0dd0520f4c39439d1ba392e26b2`）
- `/assets/index-W7WEeNdf.css`（HTTP 200，sha256 `4da25e2c66afbef0f3f77b1fdf0aeda2d54971c015c530c62a936d8ddd107593`）
- 线上 index.html 因平台注入「Made with Qoder」水印脚本，服务端 sha256 为 `b07ee19cdb3c85d783ca14ae01f0cbc7f5eb8c10959ef0549d37dd877aa1bedb`，本地与描述符为 `cd327ccd…8eff`（仅水印差异）

## 2026-11-28 09:41（本地时间）· 发布 v5（工单7 首屏/卡片 + 工单8 证据区/对比页）

### 构建

| 项 | 值 |
| --- | --- |
| 命令 | `cd app && npm run build` |
| 结果 | 退出码 0，`✓ built in 1.22s`，无报错 |
| 主包 | `index-chcuhYo6.js` 200.22 kB（gzip 66.10 kB） |
| 样式 | `index-W7WEeNdf.css` 34.10 kB（gzip 7.41 kB） |

### 发布方式

- 会话工作目录内暂存 `litmatrix-deploy/dist`（仅 `app/dist` 构建产物副本，不含源码）
- `projectRoot` = 会话根目录，`webDirectory` = `litmatrix-deploy/dist`，`spa: true`
- 复用既有 projectId / siteId，未新建站点，访问策略保持 `public`

### 发布结果

| 项 | 值 |
| --- | --- |
| actionId | `f4b72bd5-3cf8-43c6-a2ad-c1edbab4fcb7` |
| deploymentId | `01a21fcf-667c-7eca-a030-05232de13d77` |
| releaseId | `01a21fcf-c235-73b6-81b0-ae86455e8e24` |
| artifactSha256 | `6ce9004ebb00801913cf7ee45c2a36d1d5f4d9378bef0f871d94e1b5419e5fe0` |
| indexSha256（index.html） | `55b01727cc48264fa147d97c0958baf08b5a845cbea73c9d24e2eef88412eeac` |
| 公网 URL | https://litmatrix-f153fs1tfng.qoder.zone |
| 发布状态 | `published: true`，`readiness: publication_completed`，无 blockers |

上一版（回滚参照）：deploymentId `01a21851-2874-7045-b65f-ce2ee1fb6987`，releaseId `01a21851-58ee-7754-8c97-62b44d5f80e7`。

### 线上资源（与本地 dist 逐字节一致）

- `/assets/index-chcuhYo6.js`（HTTP 200，sha256 `c90d3f05e755f90d3ac3ddfa6c5672ef0f4b8898401e1c127eae871f1a067aed`）
- `/assets/index-W7WEeNdf.css`（HTTP 200，sha256 `4da25e2c66afbef0f3f77b1fdf0aeda2d54971c015c530c62a936d8ddd107593`）
- 线上 index.html 因平台注入「Made with Qoder」水印脚本，服务端 sha256 为 `77ed8ce75404575a6846b813aaafc578c0ad166b7b31bca1f7ea581dc59cd671`，本地与描述符为 `55b01727…eeac`（仅水印差异）

## 2026-11-25 22:13（本地时间）· 重新发布文献矩阵 LitMatrix

### 构建

| 项 | 值 |
| --- | --- |
| 命令 | `cd app && npm run build` |
| 结果 | 退出码 0，51 modules，1.05s，无报错 |
| 产物 | `app/dist/`（`index.html` 6.28 kB + `assets/`） |

### 发布目标

| 项 | 值 |
| --- | --- |
| 站点 | 文献矩阵 LitMatrix（`slug=litmatrix`，访问策略 `public`） |
| projectId | `01a20293-84d8-7039-ac3c-214bd5d4f2fc` |
| siteId | `01a20293-84d8-7d46-b46f-aaa82f641cb4` |
| host | `litmatrix-f153fs1tfng.qoder.zone` |

### 发布结果

| 项 | 值 |
| --- | --- |
| actionId | `b3d81c6e-4f2a-49d7-9a15-7c0e2f6b8d41` |
| deploymentId | `01a2130c-d7b7-7970-a6c4-f4cf7b4c2d10` |
| releaseId | `01a2130d-1ce8-7e3f-b049-80568622993f` |
| artifactSha256 | `e2b824b2ee6f9e4818c0ef674b444acf8fa2ed64a111301d061a8d62cd64d2d2` |
| indexSha256（index.html） | `c8b6f03f0dd968ab8437dcf084b6e636b50a2ab4e5e998cce9af87559d24b16e` |
| 公网 URL | https://litmatrix-f153fs1tfng.qoder.zone |
| 发布状态 | `published: true`，`readiness: publication_completed`，无 blockers |

上一版（回滚参照）：deploymentId `01a21306-38c6-7af8-931f-647592a191c5`，artifactSha256 `61156baaf55cb035b056010f0d1e67f245582cb36ae1422afb271b5f0a89a921`。

### 线上资源名（与本地 dist 一致）

- `/assets/index-D9u_VAIP.js`
- `/assets/index-CZJsNHTZ.css`

### 验证结果（curl）

| 检查 | 结果 |
| --- | --- |
| `GET /` | 200，`text/html; charset=utf-8`，页面含 `#boot` 骨架与正确 `<title>`，引用上面两个资源名 |
| `GET /assets/index-D9u_VAIP.js` | 200，`application/javascript`，`Content-Length: 190970`（= 本地 190970），sha256 `2a8727c9…f74a` 与本地**逐字节相同** |
| `GET /assets/index-CZJsNHTZ.css` | 200，`text/css`，sha256 `55f2e1a4…7e56` 与本地**逐字节相同** |

线上 `index.html` 与本地文件内容一致（仅平台自动追加 `crossorigin` 属性），因此 sha256 不同（本地 `c8b6f03f…` / 线上 `ca82863d…`），引用资源名一致。

### 备注：为什么从暂存目录发布

Qoder Sites 要求 `prepare_site.projectRoot` 必须位于当前会话工作目录内（宿主校验真实路径边界），本项目在 `D:/claude/qoder-litmatrix/app`，直接以它为 projectRoot 会返回 `sites_current_session_required`。
本次做法：在会话目录内建 `C:\Users\罗靖皓\.qoderworkcn\workspace\mwrllpj7i62t0dum\litmatrix-deploy\`，只放入 `app/dist` 的完整副本 + 项目原有站点描述文件副本（源码未复制、未修改任何业务代码），以该目录为 projectRoot 完成 prepare/publish；副本与本地 `dist` 用 `diff -r` 校验一致。
发布后已把更新过的 `.文献矩阵 LitMatrix.qoder.site`（含新 deploymentId / artifactSha256）同步回项目根目录，避免描述文件指向旧版本。以后要再发布，可复用该暂存目录更新 `dist`，或把会话工作目录切到项目目录后直接发布。
