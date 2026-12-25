# Web-Cenj 项目交接文档 (`HANDOFF.md`)

> **外卖文案** · 单人催收、个人消费明细和待结总览按元信息模板输出，留空不额外追加姓名、金额或日期。编辑框在手机上按内容折行，支持手动换行与插入变量。已验证模拟账本下单人催收的保存、重载及复制。
> **外卖修复** · 切店后保留已有菜品、费用或备注的原单，新店首道菜自动开单。继续旧单请点选对应拼单。历史账本不自动拆分。
> **当前状态** · AI 画室已重构为 **NexGPU / 通用云端 GPU 双模式架构**（`direct` 直连地址模式 + `agent` 安全连接器模式），实机 NexGPU `RTX A4000` 已验证自动接管内部 `17860` Forge 与 Cloudflare Quick Tunnel 原生工作台就绪。Forge、ComfyUI 两个独立中转 Worker 已部署 `redirect: "manual"` 修复，线上代码与仓库一致，两个 /_studio 入口均返回 200。
> **上次合并** · `main` 已合并 `studio/native-workspace`（`cca32da`）。新增双引擎原生工作台、Drive 原生文件同步与 FP32 VAE 解码。
> **上次修复** · 修复 `agent.py` 从 Google Drive 拉取模型因缺失 `User-Agent` 被 Cloudflare WAF 拦截报 `HTTP Error 403` 的问题（补齐 `User-Agent`、`acknowledgeAbuse=true` 与错误正文打印）；修复 `TunnelManager` 在 `cloudflared` 退出时无退避、每 2 秒无限 `Stopping/Starting Cloudflare Quick Tunnel` 刷屏的问题（新增指数退避与 stderr 报错摘要）；此前已上线接管引擎后自动同步 Google Drive 全量模型软链与 `curl -fL` 命令生成器。
> **上次更新** · 2026-12-22，在 `/key`（`key.html`、`src/pages/key/main.ts`）与订阅后端（`functions/api/subscription.ts`、`sub.ts`、`sub-links.ts`）接入「八戒」机场：支持官网面板域名 + 邮箱密码登录同步、统一免密永久直链 `/api/sub?type=bajie` 与临时分享链接；补充八戒裸 IP 域名拦截、同步与中转双侧自动重写为 `panel_domain` 与脱敏诊断头（`X-Sub-Upstream-Source` / `Host-Type` / `CF-Error`）；此前完成 AI 画室 Drive 模型下载进度/断点续传/空目录日志区分。
> **本地验证** · `npm run format && npm run check`（30 个测试文件、172 个用例）+ `tests/studio_worker_test.py`（21 个 Python 用例）。
> **文档性质**：全站架构与交接手册，接口行为以具体路由和部署配置为准。
>
> **⚠️ 强制同步规范（所有 AI / Agent 必须遵守）**：见 [`AGENTS.md`](./AGENTS.md)。任何接手或修改本仓库的 AI，在动手前必须先通读本文档；每次完成功能改动、结构调整、分支合并或状态变更后，**必须同步更新本 `HANDOFF.md`**（包括分支/提交状态、文件地图、进度审计与避坑指南），严禁只改代码不更新交接文档。**通过 `npm run format && npm run check` 后必须直接 `git commit` 并推送到远端 `main`（除非用户明确要求暂不提交或另开分支）。**

---

## 1. 项目一句话定位与核心架构

`web-cenj` 是一个部署在 **Cloudflare Pages 全球边缘网络** 上的个人数字空间与工具集（17 个 HTML 入口，含 1 个兼容跳转页与 1 个独立车展页、暖纸感/暖炭黑双色设计），集成了 **英语词典与高亮速记卡、航拍图库与流媒体点播、云端 GPU（NexGPU）AI 画室、资源网盘与代理订阅中心、休闲游乐场，以及导航中隐藏的记账/留言/Clash 云控工具**。

### 核心技术栈
- **前端多页应用（Vite 6 MPA）**：纯原生 TypeScript（`strict: true` + `noUncheckedIndexedAccess: true`）+ 模块化 CSS + `@fontsource` 本地打包字体（`Newsreader`、`Noto Serif SC Variable`、`Plus Jakarta Sans`、`IBM Plex Mono`，已移除外部 `fonts.loli.net` CDN 依赖）。无 React/Vue 运行时框架。
- **全站统一外壳（App Shell & Quick Pick）**：除 `upload.html` 兼容跳转与 `car-viewer.html` 独立展台外，15 个页面均通过 `initAppShell({ activePage })` 注入左侧导航栏、移动端顶栏/抽屉、明暗主题自动同步、以及 **VS Code 风格 Quick Pick 全局命令面板（`⌘K` / `⌘⇧P`）**。
- **边缘后端（Cloudflare Pages Functions）**：位于 [`functions/`](./functions/)，包含全局中间件 `_middleware.ts`、公共库 `_lib/*`（含 `studio.ts`、`sd-direct.ts`）和 30 个 `/api/*` 路由文件（含 `[[catchall]].ts` 兜底），另有独立的 `/dav/*` WebDAV 路由。
- **EdgeOne Pages**：第二个站点入口，`edge-functions/` 将同源 `/api/*` 转发到 `web-cenj.pages.dev`，两个入口共用 Cloudflare 的鉴权、D1 和 KV。浏览器缓存和离线数据仍按域名隔离。
- **前后端共享契约**：[`shared/types.ts`](./shared/types.ts) 定义前后端共用数据结构，前后端分别使用 [`tsconfig.json`](./tsconfig.json) 与 [`tsconfig.functions.json`](./tsconfig.functions.json) 校验。
- **持久化与离线缓存**：
  - **Cloudflare D1 (`DB` / `web-vocab-db`)**：`data/schema.sql` 初始化 7 张基础表，其他业务表由 `functions/_lib/db.ts` 按需创建。基础表覆盖的业务包括词库、词根衍生、站点点击、视频元数据、Clash 与订阅配置、2050 过词同步、秘密留言板。
  - **Cloudflare KV (`TAKEOUT_KV` / `CLICKS_KV`)**：用于账本迁移、镜像备份和降级存储，以及点赞计数降级存储。账本主存储为 D1 `takeout_ledger`。
  - **浏览器 IndexedDB / localStorage**：[`vocab.html`](./vocab.html) 与 [`recite.html`](./recite.html) 将万词库与 2050 词库缓存在 IndexedDB 中，规避 iOS Safari `localStorage` 容量限制。
- **质量与构建工具链**：Biome 1.9.4（格式与静态检查）+ TypeScript 5.7 + Vitest 3（`happy-dom` 环境）+ Vite 6。

### 核心数据流与状态流
1. **页面初始化流**：除 `upload.html` 外的页面 在 `<head>` 先通过一段内联脚本读取 `localStorage["cenj_theme_v1"]` 与 `prefers-color-scheme` 预设 `data-theme="light|dark"` 防白屏闪烁；随后加载页面入口 `src/pages/<page>/main.ts` → 调用 `initAppShell({ activePage })` → 挂载侧边栏 / 移动顶栏 / 主题监听（[`src/core/theme.ts`](./src/core/theme.ts)）/ 命令面板（[`src/core/command-palette.ts`](./src/core/command-palette.ts)）。
2. **访问控制**：全局中间件处理 API 预检和异常，权限由各路由自行校验。管理员操作可调用 [`verifyAdminPassword`](./functions/_lib/auth.ts)，网盘还通过 [`pan-auth.ts`](./functions/_lib/pan-auth.ts) 处理分权限 API Key。隐藏指令只控制入口展示，不能替代服务端鉴权。第 3 节列出各路由的实际要求。
3. **搜索与隐藏入口流**：
   - 可见导航（[`NAV_ITEMS`](./src/core/nav-config.ts)）共包含 **5 组 13 项**：首页、英语查词、智能过词、视界画廊、AI 画室、资源网盘、2048、航拍拼图、记忆翻卡、3D 展厅、方块世界、签名展板、地平线（原「投递视频」已合并入视界画廊，`upload.html` 保留跳转兼容）。
   - **4 个隐藏工具**（[`takeout.html`](./takeout.html)、[`board.html`](./board.html)、[`clash.html`](./clash.html)、[`key.html`](./key.html)）不在任何菜单或提示文案中暴露，仅当用户在首页 Omnibox 或全局命令面板**精确完整输入** `/bill`、`/msg`、`/clash`、`/key` 时，由 `matchSlashCommands()` 匹配触发跳转。

---

## 2. 关键目录与核心文件地图

```text
web-cenj/
├── index.html                    # 1. 首页工作台（太阳时段问候 + 点赞计数 + Omnibox 搜索/隐藏指令入口）
├── vocab.html                    # 2. 英语查词与词根词族系统（11,160+ 词）
├── recite.html                   # 3. 高考 2050 核心词速记卡（云同步 + 测验）
├── gallery.html                  # 4. 统一视界画廊（航拍默认相册 + 照片/视频分级直传 + 缩略图/封面 + 缩放灯箱）
├── studio.html                   # 5. AI 画室（云端 GPU · 直连地址 / 安全连接器双模式 · ComfyUI / SD Forge 生图工坊）
├── upload.html                   # 6. 兼容重定向页（自动跳转 ./gallery.html?upload=1）
├── pan.html                      # 7. 云端文件库网盘（分级上传/下载、公开私密双模式、在线预览）
├── games.html                    # 8. 独立摸鱼游乐场（2048 / 航拍拼图 / 记忆翻卡，支持 ?tab=）
├── car-viewer.html               # 赛车模型独立展台（GLB、Draco、旋转缩放）
├── models.html                   # 9. 3D 展厅（Three.js 多文件模型独立展台，?model= 切换 + 一键全屏）
├── voxel.html                    # 10. 方块世界（Three.js 第一人称多人共创体素沙盒，D1 增量云同步 + 昼夜光影）
├── sign.html                     # 11. 签名展板（全站共享无限矢量画布签名墙，D1 增量同步 + 开放整笔橡皮擦）
├── horizon.html                  # 12. 地平线（Three.js 暮光湖环线 + 潮汐海岸双赛道、5 辆车模、车库选图选车，漂移/测速/环道计时赛 + D1 分赛道排行榜）
├── takeout.html                  # 13. [隐藏] 沙县外卖多人记账助手（/bill）
├── board.html                    # 14. [隐藏] 秘密留言板（/msg）
├── clash.html                    # 15. [隐藏] Windows PC Clash Verge 远程控台（/clash）
├── key.html                      # 16. [隐藏] 私人订阅（永久+临时）与美区 Apple ID 中枢（/key）
│
├── public/
│   ├── _headers                  # Cloudflare Pages 静态资源强缓存规则
│   ├── studio/agent.py           # 通用云端 GPU 安全连接器脚本（优先无损接管本机 ComfyUI/Forge、模型自动发现、中继/隧道、idle_action）
│   ├── voxel/                    # Fusion Pixel 12px 中文像素字体及 SIL OFL 1.1 许可
│   ├── horizon/                  # 地平线车模本地资产（ferrari.glb 1.7M、cape_gt.glb 788K、gravel_rs.glb 797K、ASSETS.md 许可清单、draco/ WASM 解码器）
│   └── models/                   # 3D 展厅静态模型子目录（原样拷贝，保留 .html / .glb / 贴图相对路径，cars/ 保存 Khronos 展品及授权）
│
├── shared/
│   ├── backend.ts                # Cloudflare 后端地址和 EdgeOne 存储直连规则
│   └── types.ts                  # 前后端共享接口与数据契约
│
├── src/
│   ├── core/                     # 全站基础设施（改外壳/导航/主题/命令面板去这里）
│   │   ├── nav-config.ts         # 导航元数据 NAV_GROUPS/NAV_ITEMS 与隐藏指令 SLASH_COMMANDS
│   │   ├── shell.ts              # 桌面可折叠侧边栏、仅首页启用的手机细长窄栏、移动顶栏与抽屉
│   │   ├── command-palette.ts    # VS Code Quick Pick 全局命令面板（⌘K / ⌘⇧P / > 命令模式）
│   │   ├── theme.ts              # 明暗主题切换 + 回到系统主题自动同步（pageshow/focus/visibilitychange）
│   │   ├── api.ts                # requestJson / postJson 统一封装
│   │   ├── dom.ts                # escapeHtml / byId 等 DOM 辅助
│   │   ├── storage.ts            # localStorage JSON 安全读写
│   │   ├── fonts.ts              # @fontsource 本地字体打包入口
│   │   ├── modal.ts              # 通用弹窗控制器
│   │   └── toast.ts              # 全局提示条
│   │
│   ├── pages/                    # 各页面独立状态机与交互模块（每页均有 main.ts）
│   │   ├── index/                # main.ts, omnibox.ts（6 时段日出日落问候+即时查词）, likes.ts, fx.ts（USD/CNY 汇率胶囊与双向换算）
│   │   ├── games/                # main.ts, games.ts（Tab 与侧栏同步）, records.ts（本地+云端纪录）, game-2048.ts, game-puzzle.ts, game-memory.ts
│   │   ├── models/               # main.ts, manifest.ts, car-viewer.ts（展厅清单、切换与赛车模型展台）
│   │   ├── voxel/                # main.ts, blocks.ts, noise.ts, atlas.ts, world.ts, mesher.ts, raycast.ts, physics.ts, sky.ts, particles.ts, hand.ts, builder.ts, controls.ts, renderer.ts, sync.ts
│   │   ├── sign/                 # main.ts, stroke-math.ts, canvas-renderer.ts, sync.ts（无限画布签名展板与 D1 增量同步）
│   │   ├── horizon/              # main.ts, cars.ts, exhibit-cars.ts, world-data.ts, physics.ts, race.ts, textures.ts, scene.ts, hud.ts, audio.ts, leaderboard.ts（地平线：多赛道数据 world-data.ts、车型/调校 cars.ts、场景与车库展示 scene.ts）
│   │   ├── vocab/                # main.ts, search.ts, derivatives.ts, word-knowledge.ts, idb.ts, csv.ts, render.ts
│   │   ├── recite/               # main.ts, engine.ts, raw-words.ts, phrases-dict.ts, idb.ts, sync.ts, render.ts
│   │   ├── gallery/              # main.ts, utils.ts（双上传/缩略图/封面）, photos.ts（121 张图库清单）, lightbox.ts（缩放灯箱）
│   │   ├── studio/               # main.ts（AI 画室：双模式控制台、计费提醒条、底模白名单切换、HTTP Mixed Content 保护、实时队列、作品灯箱）
│   │   ├── upload/               # main.ts（重定向 ./gallery.html?upload=1）
│   │   ├── pan/                  # main.ts, utils.ts, zip.ts（云端文件库分级上传/预览/公开私密控制/批量管理与ZIP打包）
│   │   ├── takeout/              # main.ts, migrate.ts, settlement.ts, cloud-sync.ts, menu-data.ts, modals.ts, export-templates.ts, export-template-modal.ts, store.ts, render.ts
│   │   ├── board/                # main.ts, identity.ts, messages.ts
│   │   ├── key/                  # main.ts（订阅管理与二维码）
│   │   └── clash/                # main.ts, api.ts, auth.ts, renderers.ts
│   │
│   └── styles/                   # base.css + shell.css + 各页面独立 CSS（含 studio.css、voxel.css、sign.css、horizon.css）
│
├── edge-functions/api/[[path]].ts # EdgeOne 同源 API 转发入口
├── functions/                    # Cloudflare Pages Functions 边缘后端
│   ├── _middleware.ts            # CORS 预检与 /api/* 异常统一 JSON 兜底
│   ├── _lib/                     # auth.ts, db.ts, env.ts, gdrive.ts, http.ts, studio.ts, sd-direct.ts, sd-session.ts, pan-auth.ts, pan-storage.ts
│   ├── dav/                      # [[path]].ts（标准 WebDAV 服务端 /dav/public/ & /dav/private/）
│   └── api/                      # auth, board, clash, click, derivatives, download, game-records, horizon, media, media-file,
│                                 # pan, pan-clips, pan-file, pan-keys, pan-raw/[[path]], recite-sync, recite-vocab, sd, sd-image,
│                                 # sign, sub, sub-links, subscription, takeout, upload-asset, video, videos, vocab, voxel, [[catchall]]
│
├── docs/Gemini-Carbon-Horizon.md  # Carbon 返工任务书（岬湾 GT、砾石 RS、潮汐海岸）
├── docs/horizon/                 # 首版车库与港口对照截图
├── data/
│   ├── schema.sql                # D1 7 张表建表 SQL
│   ├── vocab.json                # 1.1 万词离线词库（Vite dev/build 自动复制到 /data/）
│   ├── gaokao_2050.json          # 高考 2050 词库 JSON
│   ├── root_families.json        # 同根词族映射
│   └── csv/                      # 原始课本 CSV 与说明（data/csv/README.md）
│
├── workers/studio/               # index.js 中转实现，forge.jsonc 和 comfyui.jsonc 分别部署
├── scripts/relay-lab/            # 通信实验与测试脚本，未接入生产
├── scripts/                      # Python 词库处理、照片清单与 D1 同步工具；gdrive_bridge.gs / gdrive_oauth_helper.py；build_horizon_cars.py（Blender 生成地平线新车模）
├── tests/                        # studio_worker_test.py 和 Vitest 单元测试（含 functions-sd.test.ts、edgeone.test.ts、voxel-builder.test.ts、horizon-race.test.ts、horizon-physics.test.ts、horizon-models.test.ts、functions-horizon.test.ts、sign-math.test.ts 等）
├── public/                       # 静态资源与 _headers（/assets/* immutable 强缓存配置）
├── vite.config.ts                # 17 入口 MPA 配置 + data/*.json 静态注入 + /api & /dav 代理(8788)
├── wrangler.jsonc                # Pages 构建目录 dist + D1 (web-vocab-db) + KV (CLICKS_KV) 绑定配置
├── biome.json                    # Biome 规则（注意忽略了 *.html、scripts、data、public）
└── .env.example                  # Cloudflare 环境变量清单模板
```

---

## 3. 环境依赖与本地启动/验证命令

### 运行环境要求
- **Node.js** 推荐 `24 LTS`，画室测试依赖内置 `node:sqlite`（生产构建由 Cloudflare Pages 执行 `npm run build`）
- **Python 3.11+** 用于画室 Worker 测试，需安装 aiohttp 和 Pillow 并运行 `python -B tests/studio_worker_test.py`
- **Wrangler CLI**（可选）：本地模拟 Cloudflare Pages Functions + D1/KV 联调时需要

### 常用命令
```bash
# 1. 安装依赖
npm install

# 2. 仅启动前端 Vite 开发服务器（注意：/api/* 与 /dav/* 会反向代理到 http://127.0.0.1:8788）
npm run dev

# 3. 前后端完整本地联调（先构建或监听 dist，再启动 wrangler pages dev）
npm run build
npx wrangler pages dev dist --port 8788

# 4. 代码格式化 + 全量质量门禁（提交前必跑）
npm run format && npm run check
# check 依次执行: biome check . -> tsc 前端 & Functions 双校验 -> vitest run -> vite build
```

### EdgeOne Pages 部署
- `cenjing.edgeone.dev` 使用项目根目录、`npm run build` 和 `dist`。保留独立的 `edge-functions/` 目录，避免平台回退到直接执行依赖 Cloudflare 绑定的 `functions/`。
- 只在 Cloudflare 配置数据库、KV 和密钥。EdgeOne 通过固定 HTTPS 上游调用原有接口，保留查询参数、必要鉴权头和 Range，禁止共享缓存或自动跟随重定向。
- EdgeOne 边缘函数请求体上限 1 MB，不支持 PROPFIND。网盘上传、剪贴板图片、图库上传及分片和 WebDAV 地址使用 `storageOrigin` 直连 Cloudflare。若添加自定义域名，需同步更新域名判断与测试。

### 环境变量与绑定配置（Cloudflare Pages）
所有密钥**不能写进代码或配置文件**，必须在 **Cloudflare Dashboard → `web-cenj` → Settings → Variables and secrets**（本地用 `.dev.vars`，已被 `.gitignore` 忽略）中注入后，执行 **Retry deployment** 生效：

| 变量 / 绑定名 | 类型 | 用途说明 |
| :--- | :--- | :--- |
| `DB` | D1 Binding | 绑定 `web-vocab-db`（ID 见 [`wrangler.jsonc`](./wrangler.jsonc)），7 张表 SQL 见 [`data/schema.sql`](./data/schema.sql) |
| `TAKEOUT_KV` / `CLICKS_KV` | KV Binding | 仓库仅绑定 CLICKS_KV，账本优先复用它，兼容 TAKEOUT_KV |
| `ADMIN_PASSWORD` | Secret | 管理员密码（认证、词库维护、媒体管理、网盘管理、展板与世界管理等） |
| `ACCESS_PASSWORD` | Secret | 旧版访问密码，当前订阅路由未调用对应校验 |
| `CLASH_DAEMON_SECRET` | Secret | 旧版守护进程校验配置，当前 Clash 路由未调用对应校验 |
| `DJJC_TOKEN` | Secret | 顶级机场订阅 Token（D1 未存储 `djjc_config` 时使用） |
| `VPN07_EMAIL` / `VPN07_PASSWORD` | Secret | VPN07 登录凭据（优先环境变量，否则回退读取 D1 `vpn07_credentials`） |
| `APPLE_ID_EMAIL` / `APPLE_ID_PASSWORD` | Secret | 订阅模块使用的共享美区 Apple ID 账号密码 |
| `GITHUB_MEDIA_TOKEN` | Secret（可选） | 网盘与画廊等服务端访问 GitHub Releases 使用 |
| `SD_WORKER_SECRET` | Secret（可选） | 手动运行 `public/studio/agent.py` 时的固定通信密钥（默认由控制台一键签发一次性 `sdw_...` 会话令牌） |
| `GDRIVE_BRIDGE_URL` / `GDRIVE_BRIDGE_SECRET` | Secret（可选，支持网页 D1 保存） | Google Apps Script 15 行令牌桥 URL 与密钥（通过 POST 请求换取短期令牌，可在 `studio.html` 管理员后台直接填入 `sd_secrets`） |
| `GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET` / `GDRIVE_REFRESH_TOKEN` | Secret（可选） | Google Drive API v3 标准 OAuth 凭据（未配置令牌桥时作为备用） |
| `GDRIVE_ROOT_FOLDER_ID` | 变量（可选） | Google Drive 根目录 ID（默认 `18oXBRnjmOtS7Tf3LISlf0vsFBIVFHwkk`，对应 `web-cenj-studio`） |

### Cloudflare Pages Functions 接口清单（`functions/api/`）
| 端点 | 方法 | 鉴权要求 | 说明 |
| :--- | :--- | :--- | :--- |
| `/api/auth` | `POST` | `ADMIN_PASSWORD` | 统一管理员密码验证入口，未配置返回 `503` |
| `/api/click` | `GET`, `POST` | 公开 | 首页点赞计数读写（`site_stats` / KV 降级） |
| `/api/board` | `GET`, `POST` | 路由未校验访问密码 | 留言、回复与点赞 |
| `/api/clash` | `GET`, `POST` | 路由未校验访问密码 | PC 守护进程心跳/状态上报与手机指令下发 |
| `/api/vocab` | `GET`, `POST` | 写入需 `ADMIN_PASSWORD` | 1.1 万词库在线检索、快照同步与词条维护 |
| `/api/derivatives` | `GET`, `POST` | 查询公开，写入需 `ADMIN_PASSWORD` | 同根派生词群检索（`word_derivatives`） |
| `/api/recite-vocab` | `GET` | 公开 | 读取 2050 词库静态或补充结构 |
| `/api/recite-sync` | `GET`, `POST` | Sync Key 校验 | 跨设备记忆标记与个性化设置云同步 |
| `/api/takeout` | `GET`, `POST` | 路由未校验访问密码 | D1 账本快照与版本号，兼容 KV 迁移、备份与降级 |
| `/api/videos` | `GET`, `POST`, `DELETE` | 写入/删除需 `ADMIN_PASSWORD` | 历史视频接口（向后兼容保留） |
| `/api/video` | `GET`, `HEAD` | 公开 | 历史视频流式透传（向后兼容保留） |
| `/api/upload-asset` | `POST` | 服务端或请求提供 GitHub Token | 历史视频直传接口（向后兼容保留） |
| `/api/media` | `GET`, `POST`, `PATCH`, `DELETE` | 公开浏览/上传；私密/编辑/删除需 `ADMIN_PASSWORD` | 统一视界画廊媒体库 CRUD、`≤20MB` D1 分块存储（`cf_d1`）、`>20MB` GitHub Releases 直传/80MB 分片（`v_media`）、缩略图/封面写入与旧 `videos` 无感迁移 |
| `/api/media-file` | `GET`, `HEAD` | 公开免密；私密需 `ADMIN_PASSWORD` | 画廊原图/缩略图/视频分级流式输出（支持 WebP 缩略图缓存、D1 分块流、GitHub 分片零内存拼接与 `Range 206`） |
| `/api/pan` | `GET`, `POST`, `PATCH`, `DELETE` | 公开浏览和上传，其他操作按管理员或 API Key 权限校验 | 文件及目录管理。网页默认 ≤20 MB 存 D1，20–90 MB 直传 GitHub Releases，更大文件使用外链。后端保留分片接口 |
| `/api/pan-keys` | `GET`, `POST`, `PATCH`, `DELETE` | `ADMIN_PASSWORD` | 管理网盘 API Key、权限及来源白名单 |
| `/api/pan-raw/*` | `GET`, `HEAD` | 公开文件免密，私密文件需读取和私密权限 | 按路径访问网盘文件 |
| `/api/pan-clips` | `GET`, `POST`, `DELETE` | 公开查看与发布；私密/删除需 `ADMIN_PASSWORD` | 网盘临时共享剪切板：文本/代码/粘贴截图（D1 存储），支持有效期自动清理、阅后即焚一次性提取与管理员私密管理 |
| `/api/pan-file` | `GET`, `HEAD` | 公开免密；私密需读取和私密权限 | 网盘文件分级流式下载/在线预览（支持 D1 分块流、GitHub 分片零内存流式拼接与 `Range` 断点续传） |
| `/api/download` | `GET`, `HEAD` | 公开 | 历史预置安装包边缘流式直链下载（向后兼容保留） |
| `/api/subscription` | `GET`, `POST` | 路由未校验访问密码 | 机场流量查询（D1 缓存 24 小时自动刷新）、VPN07 与八戒 V2Board 账号登录刷新、美区 Apple ID 凭证下发 |
| `/api/sub` | `GET`, `HEAD` | 永久直链 / `?token=tmp_...` | 多客户端订阅下发：支持 Clash YAML、`v2rayN`（自动识别 UA 或 `?format=v2ray` 返回原生节点列表），支持永久直链（`?type=djjc\|vpn07\|bajie`）与限时/限次/可吊销的临时私人链接（`?token=...`），并在 [`key.html`](./key.html) 内置本地 SVG/PNG 订阅二维码生成 |
| `/api/sub-links` | `GET`, `POST`, `PATCH`, `DELETE` | 路由未校验访问密码 | 临时私人订阅链接生成（支持 `djjc` / `vpn07` / `bajie`）、状态查询、吊销与删除 |
| `/api/voxel` | `GET`, `POST`, `PATCH`, `DELETE` | 浏览/建造/新建世界公开；锁定/重置/删除需 `ADMIN_PASSWORD` | 方块世界公共沙盒 D1 增量方块同步（单次 ≤ 100 块、单调 `revision` + `epoch` 重置检测、自动预置 `public-oasis`） |
| `/api/game-records` | `GET`, `POST` | 公开（匿名静默刷新） | 游乐场小游戏（`2048` 最高分、`puzzle` / `memory` 最少步数）全站共享 D1 云端纪录读写 |
| `/api/sign` | `GET`, `POST`, `PATCH` | 全站浏览/书写/擦除公开；锁定/清空需 `ADMIN_PASSWORD` | 签名展板共享无限矢量画布 D1 增量同步（单次 ≤ 50 笔 `put/delete`、墓碑 `deletedIds` 同步、只读锁定与 `epoch` 清空重置） |
| `/api/horizon` | `GET`, `POST` | 公开（匿名提交与查询） | 地平线全站 D1 竞速排行榜（`?track=twilight_lake|tidal_coast` 分赛道；`speed_trap` 测速、`drift_score` 漂移连击、`lap_time` 环道单圈前 10 榜，每（赛道，类别）自动前 50 裁剪；提交可带 `trackId`/`modelId`，无效赛道返回 400） |
| `/api/sd` | `GET`, `POST` | 访客可免密文生图/图生图、切换白名单底模、查看公开作品；私密查看、工作流、画廊收录、配置/直连测速/签发连接器命令需管理员验证 | 双模式云端 GPU（`direct` 直连 ComfyUI/Forge、`agent` 安全连接器队列与中继）；对访客自动脱敏 `direct_url`/`console_url`/`hourly_rate`/`remote_models`/`tunnel_url` |
| `/api/sd-image` | `GET`, `HEAD`, `POST` | 私密图片只允许管理员访问，上传需 Worker 身份和有效的 `X-SD-Lease` | Drive 优先，D1 分块回退，读取禁止缓存 |
| `/api/*` | `*` | - | `[[catchall]].ts` 返回规范 404 JSON |

八戒永久中继已与 `djjc` / `vpn07` 统一为 `/api/sub?type=bajie`（同时支持 `/key` 临时链接与二维码）。在 `/key` 绑定「官网 HTTPS 面板域名 + 邮箱 + 密码」后保存至 D1 `clash_control`（`bajie_credentials` / `bajie_sub`，兼容旧表 `private_sub_sources` 与可选环境变量 `BAJIE_DOMAIN`/`BAJIE_EMAIL`/`BAJIE_PASSWORD`）。Cloudflare Fetch 使用 `redirect: "manual"`，将重定向视为失败，并设置 10 秒超时；八戒若将有效订阅标为 `text/html`，中继按正文识别 Clash YAML 或 v2ray 节点列表并返回正确 MIME。EdgeOne 上使用 `format=v2ray` 显式选择 v2ray 格式。

### D1 数据库初始化与词库脚本（[`data/schema.sql`](./data/schema.sql)）
D1 核心表：`textbook_words`、`word_derivatives`、`site_stats`、`videos`、`clash_control`、`recite_sync`、`guestbook_messages`，以及按需幂等自动创建的网盘表（`pan_files`、`pan_blobs`、`pan_folders`、`pan_api_keys`、`pan_meta`、`pan_clips` via [`ensurePanTables`](./functions/_lib/db.ts) & [`ensurePanClipsTable`](./functions/_lib/db.ts)）、画廊媒体表（`media_items`、`media_blobs`、`media_thumbs`、`media_meta` via [`ensureGalleryTables`](./functions/_lib/db.ts)）、临时订阅链接表 `sub_temp_links`（[`ensureSubLinksTable`](./functions/_lib/db.ts)）、外卖账本表 `takeout_ledger`（[`ensureTakeoutTable`](./functions/_lib/db.ts)）、方块世界公共沙盒表 `voxel_worlds` / `voxel_blocks`（[`ensureVoxelTables`](./functions/_lib/db.ts)）、游乐场小游戏纪录表 `game_records`（[`ensureGameRecordsTable`](./functions/_lib/db.ts)）、签名展板表 `sign_board_meta` / `sign_strokes`（[`ensureSignTables`](./functions/_lib/db.ts)）、地平线排行榜表 `horizon_scores`（[`ensureHorizonTables`](./functions/_lib/db.ts)）与 AI 画室表（`sd_config`、`sd_worker`、`sd_jobs`、`sd_image_blobs` via [`ensureSdTables`](./functions/_lib/db.ts)）。初始化与词库维护命令：
```bash
npx wrangler d1 execute web-vocab-db --remote --file=data/schema.sql
python scripts/seed_d1.py
python scripts/seed_cet.py
python scripts/verify_vocab.py
```

---

## 4. 当前开发进度审计（已完成 vs 待收尾）

- **自定义导出文案** · 三类账单的元信息由 `export-templates.ts` 定义，`settlement.ts` 只渲染一次。仅完整匹配旧版默认模板时升级元信息，`metaVersion: 2` 保留用户后续清空或定制结果。5 类模板的文本字段统一使用 textarea，软折行不改变导出内容。保留旧浏览器高度自适应逻辑与各模板的开关可见性。修改时同步检查 `takeout.html`、`src/styles/takeout.css`、`src/pages/takeout/export-template-modal.ts` 与 `tests/takeout-settlement.test.ts`。
- **外卖拼单归属** · `store.ts` 的 `selectOrderShop` 仅复用无菜品、无费用、无备注的空单。切到其他店铺时允许 `activeBatchId` 为空，渲染和加菜不得回退到当天最后一单。`selectOrderDate` 处理切日期和显式选单并同步菜单。纸感清单、平台加减、规格弹窗和自由记账共用店铺校验。回归见 `tests/takeout-settlement.test.ts`。

- **原生中转** · 2026-12-21 更新 cenj-forge 和 cenj-comfyui，保留各自 ENGINE 与 HUB 绑定。入口可访问仅证明引导页面可用，需结合连接器握手和新鲜心跳中的 tunnel_available 判断原生连接。

- **AI 画室（NexGPU 双模式重构完成）** · [前端](./src/pages/studio/main.ts)、[任务接口](./functions/api/sd.ts)、[直连引擎](./functions/_lib/sd-direct.ts)、[工具库](./functions/_lib/studio.ts)、[存储接口](./functions/api/sd-image.ts)、[会话](./functions/_lib/sd-session.ts)、[连接器](./public/studio/agent.py)。已完全移除 Kaggle 唤醒/配额逻辑，支持 `direct` 直连地址（SSRF 防护 + ComfyUI 异步 / Forge 直出 + 可选 Basic/Bearer + 一键测速读取模型）与 `agent` 安全连接器（签发一次性 `sdw_...` 启动命令、自动无损接管本机 ComfyUI/Forge、模型自动发现、保留 Cloudflare Workers 中继与 Quick Tunnel 回退）；管理员专属计费提醒条显示当前模式、在线计时与单价预估。待用户在真实 NexGPU 实例端到端实测。
- **地平线已修复**：最后一次选车生效，首次下载失败可重试，按每条赛道的最佳圈车型加载幽灵。Chromium 模拟了 458 首次请求失败、GT 请求延迟、458 玩家与 RS 幽灵、暂停切车及回到默认车型后的 URL 更新。
- **车模返工（第 1 阶段，已完成未经浏览器验证）**：`scripts/build_horizon_cars.py` v3 重建两车——真镂空车窗（`window_trim`/`glass`）、独立轮拱衬筒 `wheel_liners`、三件式后视镜 `mirror_caps/stalks/glass`、四层灯具（`lights_red` 位置灯 / `lights_brake` 刹车灯 / `lamp_lenses` 烟熏灯罩 / 前灯）、分叉锻造与拉力 12 辐轮毂；`scene.ts` 新增 `brakeLightMaterial`、感知抽屉的车库镜头（`garageStageTime`）；`tests/horizon-models.test.ts` 增加 GLB 体积（350KB–1.8MB）、节点与材质校验。**未验证**：游戏内车库/港口截图、手机 390×844 视觉、真实 FPS、连续切车内存、跨车型幽灵/重试回归（沙箱浏览器对 glb 返回 403、软件 WebGL 超时，仅 DOM 测量与单测）。第 2 阶段（潮汐海岸地图返工）未开始，下一步需在真实 GPU 浏览器验证。
- **待 Carbon 返工（地图部分仍待办）**：[车模与潮汐海岸美术任务书](./docs/Gemini-Carbon-Horizon.md)附首版截图，以暮光湖环线为参照验收整圈路线节奏、场景衔接、地标与光照，并检查车模的座舱、车身和尾部。
- **已合并到 `main`**：新增「潮汐海岸」赛道（约 3.85 km、7 赛段、14 检查点、2 测速区、5 地标）和原创 Blender 车模「岬湾 GT」「砾石 RS」；车库可任意组合赛道与车型并实时 3D 预览；排行榜按赛道分榜。
- **待验证（未实测）**：真机多点触控（无头浏览器无触屏仿真）；真实帧率（软件 WebGL，桌面 60 / 手机 30 FPS 目标未测）；真实 D1 与 EdgeOne 联调；车库连续切换 ≥5 次的内存增长；竖屏 390×844 车库抽屉 `box-sizing` 修复与「砾石 RS」车库特写的浏览器复测（浏览器子代理额度耗尽）。
- **已知局限**：新车模为 Blender 程序化硬表面建模，精细度低于写实 458；`vite preview` 对非本机 Host 返回 403，本地浏览器验证请用 `python3 -m http.server --directory dist`。

- **已完成并已验证通过的功能**：
  - 八戒可通过独立密钥访问私人订阅中继，两站共用 D1 配置。
  - 增加 EdgeOne API 代理和上传直连，沿用原有数据库与文件存储，无需迁移或重新初始化。
  - 全站 15 个 MPA 入口迁移与全栈 TypeScript 强类型改造。
  - 首页 Claude 纸感布局：6 时段日出日落精细问候（无个人姓名）、Omnibox 即输即查（支持 `/api/vocab` 失败时降级读 `./data/vocab.json`）、心形点赞胶囊、桌面与手机顶部主题切换按钮，以及 Omnibox 下方的 **USD/CNY 汇率胶囊**（[`fx.ts`](./src/pages/index/fx.ts)，直连免密双源 `open.er-api.com` / `api.frankfurter.app` + `localStorage` 30 分钟缓存，展示 2 位小数，点击展开双向换算器、快捷金额 `10/100/1000` 与手动刷新）。
  - **首页专属可折叠细长图标窄栏** + 非首页保留标准桌面可折叠侧边栏与手机端顶栏抽屉（已移除侧边栏与手机抽屉内搜索触发框，替换为横线分割 `.app-sidebar-divider`；打开手机抽屉时通过 `drawer-open` 类与遮罩 `touchmove` 拦截锁定背景页面滚动）。
  - **VS Code 风格 Quick Pick 全局命令面板**（`⌘K` 搜索页面/单词/主题、最近使用置顶、`⌘⇧P` 或输入 `>` 进入命令模式并高亮模糊匹配）。
  - **系统主题自动同步修复**：手切回到与系统一致的主题时自动清除 `localStorage` 覆盖，并监听 `pageshow` / `focus` / `visibilitychange` / `storage`。
  - **独立游乐场 [`games.html`](./games.html)**：支持 `?tab=2048|puzzle|memory` 与侧边栏高亮同步，三款游戏均支持并排展示**本地纪录**（`localStorage`）与**全站共享云端纪录**（[`src/pages/games/records.ts`](./src/pages/games/records.ts) + [`functions/api/game-records.ts`](./functions/api/game-records.ts) D1 `game_records`，页面加载时自动将更优的已有本地纪录同步至云端，匿名静默刷新并弹 Toast 庆祝：2048 最高分防抖+终局兜底同步，拼图与翻卡最少步数通关即时提交）；航拍拼图与记忆翻卡复用画廊图库清单（[`photos.ts`](./src/pages/gallery/photos.ts)）；记忆翻卡（[`game-memory.ts`](./src/pages/games/game-memory.ts)）已实现开局 100% 并发预加载与进度遮罩（`#memPreloadOverlay`），移除 `loading="lazy"` 并改为原地 DOM class 切换翻转；航拍拼图（[`game-puzzle.ts`](./src/pages/games/game-puzzle.ts)）基于曼哈顿距离+线性冲突的 A*/加权 A* 求解器（[`solvePuzzle`](./src/pages/games/game-puzzle.ts#L217)）支持 3×3 与 4×4 的「提示一步」高亮闪动、70ms/步「自动求解」快速演示（不弹结算遮罩），以及可选「显示编号」角标开关。
  - **隐藏工具严格隐身且免密直达**（[`matchSlashCommands`](./src/core/nav-config.ts) 全等匹配 + 移除所有页面提示；`/bill` [`takeout.html`](./takeout.html)、`/msg` [`board.html`](./board.html)、`/clash` [`clash.html`](./clash.html)、`/key` [`key.html`](./key.html) 均已取消页面与对应接口的密码门禁，隐藏入口仅用于界面导航；首页 Omnibox 与全局命令面板输入 `/` 时按指令前缀严格过滤（[`filterSlashNavItems`](./src/core/nav-config.ts)）并支持 `↑`/`↓` 选择、`Tab` 补全、`Enter` 跳转公开页面指令，隐藏命令仍保持严格隐身仅完整输入匹配）。
  - **智能过词彻底重构（[`recite.html`](./recite.html) / [`src/pages/recite/*`](./src/pages/recite/main.ts)）**：移除 390px 模拟手机壳、底部 TabBar、卡片盒外框、真题变形/短语块与前后端助记笔记字段（`memos` 已从 `/api/recite-sync`、[`shared/types.ts`](./shared/types.ts) 与 6 列 CSV 中彻底移除）；主过词界面采用无卡片开阔画布 + 底部 `position: fixed` 锚定三态熟练度栏（`.mark-dock`，按钮位置恒定丝毫不动，支持左右滑动/拖拽与 `←/→` 切词），并支持全屏纯享专注模式（`#zenFullscreen`，仅显示单词与中文）；**自测练习**修复 `[hidden]` 被 `display: flex/grid` 覆盖导致题型重叠的 Bug，升级为 5 选 1 紧凑无卡片开阔画布（`看英选中` / `看中选英` / `听音选义` / `拼写` / `全部混合`），答对 650ms 自动下一题，答错停住显示正解并提供一键「标不会 / 标模糊」快捷按钮。
  - **资源网盘彻底重构（[`pan.html`](./pan.html) / [`src/pages/pan/*`](./src/pages/pan/main.ts) / [`functions/api/pan.ts`](./functions/api/pan.ts) / [`functions/api/pan-file.ts`](./functions/api/pan-file.ts)）**：移出原有机场订阅与 Apple ID 前端界面（后端 `/api/sub` 与 `/api/subscription` 保持兼容），重构为统一 Claude Editorial 风格的云端文件库；实现按体积自动分级存储（`≤ 20 MB` 走 Cloudflare D1 `512 KB` 分块直存、`20–90 MB` 单步直传 GitHub Releases `v_pan`、`> 90 MB` 网页引导登记外链，旧分片文件仍可流式下载），支持公开/私密双模式（免密公开浏览/下载/上传，网页管理员通过 `ADMIN_PASSWORD` 解锁，外部接口另支持分权限 API Key）、拖拽多文件上传、常见文件在线预览与首批 3 个经典安装包自动一次性预置。
  - **视界画廊与视频系统重构（[`gallery.html`](./gallery.html) / [`src/pages/gallery/*`](./src/pages/gallery/main.ts) / [`functions/api/media.ts`](./functions/api/media.ts) / [`functions/api/media-file.ts`](./functions/api/media-file.ts)）**：保留 121 张航拍图作为默认「航拍精选」相册（游乐场拼图/翻卡零破坏），并将原「投递视频」合并进画廊（[`upload.html`](./upload.html) 自动重定向 `./gallery.html?upload=1`）；支持照片+视频双上传与全页拖拽、`≤20MB CF D1 / 20–90MB GitHub 直传 / >90MB 80MB 分片` 分级存储、浏览器自动生成 WebP 缩略图与视频首帧封面、自定义相册、与网盘一致的公开/私密双模式权限控制、升级版滚轮/双指缩放与原图下载灯箱，以及旧 `videos` 表无感自动迁移。
  - **已合入 `main` 并清理旧文档**：已合并 PR #7，删除过期冗余的 `PROJECT_ARCHITECTURE.md`，全部内容整合至本 `HANDOFF.md`。
  - **中文字体本地化打包与静态资源强缓存**：全站 14 个使用外壳的 HTML 已移除外部 `fonts.loli.net` CDN 依赖，改为通过 `@fontsource-variable/noto-serif-sc` 在 [`src/core/fonts.ts`](./src/core/fonts.ts) 本地打包并在 [`src/styles/base.css`](./src/styles/base.css) `--font-serif` 优先引用 `"Noto Serif SC Variable"`；新增 [`public/_headers`](./public/_headers) 为 `/assets/*` 配置 `Cache-Control: public, max-age=31536000, immutable`。
  - **网盘外部接口（标准 WebDAV + 跨站文件托管 + 多 API Key）**：新增 [`functions/dav/[[path]].ts`](./functions/dav/%5B%5Bpath%5D%5D.ts)（`/dav/public/` 与 `/dav/private/` 完整目录树、Basic Auth 鉴权）、[`functions/api/pan-raw/[[path]].ts`](./functions/api/pan-raw/%5B%5Bpath%5D%5D.ts) 友好直链、[`functions/api/pan-keys.ts`](./functions/api/pan-keys.ts)（D1 SHA-256 多密钥与 CORS 白名单管理）；扩展 [`functions/api/pan.ts`](./functions/api/pan.ts) 支持 `multipart/form-data` 上传与 `folder_path`；[`pan.html`](./pan.html) 顶部常驻「API / WebDAV」接入文档与密钥管理弹窗。
  - **英语查词系统重构（[`vocab.html`](./vocab.html) / [`src/pages/vocab/*`](./src/pages/vocab/main.ts) / [`src/styles/vocab.css`](./src/styles/vocab.css)）**：彻底迁移至全站统一的 Claude Editorial 暖纸/暖炭黑双模式双栏工作台（桌面端左精简聚合列表 + 右实时完整词典详情，移动端紧凑列表 + 滑出详情抽屉）；支持中英双语混搜（英文原词/变形还原/中文释义反查）、同词多册聚合展示、`/` `↑` `↓` `Enter` `Esc` 键盘全操控、同根词连续跳转面包屑返回栈、有道真人美音/英音切换（离线自动回退浏览器 TTS）；顶部提供「查词典 / 批量判词」分段 Tab 切换（全页左栏判词列表直接联动右侧实时词典详情面板），「词库管理」轻量收纳至顶部工具弹窗。
  - **网盘下载加速优化**：[`functions/_lib/pan-storage.ts`](./functions/_lib/pan-storage.ts) 新增公开文件 `caches.default` 边缘缓存、`cf_d1` 4 分块并发预读、使用 `FixedLengthStream` 在 `GET` 响应中保留 `Content-Length`（防止长连接中途断流时浏览器误判下载完成导致文件残缺）并为 `gh_chunked` 增设断流自动 `Range` 偏移重试；[`functions/_lib/db.ts`](./functions/_lib/db.ts) 对 `ensurePanTables` 按 `D1Database` 实例做 Isolate 级缓存避免重复建表查询；[`src/pages/pan/main.ts`](./src/pages/pan/main.ts) 与 [`src/pages/pan/utils.ts`](./src/pages/pan/utils.ts) 为 GitHub 直传与外链文件增加「镜像加速」（`ghfast.top` 免代理国内加速）与「直连」原链入口。
  - **网盘管理员上传储存方式自选（`auto` / `cf_d1` / `gh_single`）**：[`pan.html`](./pan.html) 在管理员解锁后于 `#uploadAdminOptions` 中展示储存方式下拉框（`#uploadStorageSelect`，移除易断流且无法单链镜像的 `gh_chunked` 分片上传模式，引导 `>90MB` 大文件改用「添加外链」自动走 GitHub 国内「镜像加速」）；[`src/pages/pan/main.ts`](./src/pages/pan/main.ts) 与 [`src/pages/pan/utils.ts`](./src/pages/pan/utils.ts) 支持按选定储存方式校验大小上限（`cf_d1 ≤ 20MB`、`gh_single ≤ 90MB`）并透传 `X-Pan-Storage-Tier` 请求头；[`functions/api/pan.ts`](./functions/api/pan.ts) 在服务端严格校验仅管理员（`isAdmin`）可覆盖默认分级策略（历史已有 `gh_chunked` 记录仍保持下载/删除兼容）。
  - **网盘临时共享剪切板（[`functions/api/pan-clips.ts`](./functions/api/pan-clips.ts) / [`pan.html`](./pan.html) `#clipModal`）**：页头新增「临时剪切板」按钮（带实时有效条目角标，支持 `?clip=1` 直达），支持纯文本/代码/链接及 `Ctrl+V` 直接粘贴或选图上传截图（≤5 MB 存 D1 `pan_clips` 表）、可选有效期（`10 分钟 / 1 小时 / 24 小时 / 7 天 / 永久有效`）与**阅后即焚**（列表中隐藏正文与图片，提取一次即原子销毁），并沿用网盘公开可看可发、管理员（`ADMIN_PASSWORD`）可发私密条目与删除任意条目的权限边界。
  - **网盘可视化文件夹与目录树管理（与 WebDAV `/dav/` 实时同步）**：[`functions/api/pan.ts`](./functions/api/pan.ts) 在 `GET /api/pan` 返回 `folders` 清单，并新增 `POST ?action=mkdir`（创建多级公开/私密目录）、`PATCH ?action=rename_folder`（递归重命名/移动目录与子文件）及 `DELETE ?folder=...`（递归删除目录与子文件）；[`pan.html`](./pan.html) 与 [`src/pages/pan/main.ts`](./src/pages/pan/main.ts) 新增面包屑导航栏（`#panBreadcrumbBar`，支持 `?folder=` URL 同步）、文件夹置顶卡片、新建/重命名弹窗（`#folderModal`）、进入目录后自动上传/添加外链至当前目录，以及编辑弹窗目录路径 `<datalist>` 自动补全。
  - **网盘批量管理与 ZIP 打包下载（[`src/pages/pan/zip.ts`](./src/pages/pan/zip.ts) / [`functions/api/pan.ts`](./functions/api/pan.ts) `?action=batch`）**：面包屑栏新增「批量管理」开关与「全选当前页」，支持同时勾选文件与文件夹并在底部浮出 `#panBatchBar` 操作栏；访客可使用零依赖纯 TS ZIP 打包下载（`≤ 50 MB`，自动保留子目录结构）与批量复制直链，管理员解锁后额外支持批量移动到指定目录（`#batchMoveModal`）、批量切换公开/私密与批量递归删除。
  - **3D 展厅独立展示页（[`models.html`](./models.html) / [`src/pages/models/manifest.ts`](./src/pages/models/manifest.ts) / `public/models/`）**：在侧边栏「04 游乐场」与 `⌘K` 全局命令面板新增「3D 展厅」入口，支持将多文件 HTML + Three.js + `.glb`/`.gltf` 模型原样放入 `public/models/<slug>/` 并在 `MODELS` 清单注册，提供模型切换栏（`?model=` 路由）、重新加载、新窗口打开与一键全屏查看；已接入赛车模型 `ferrari-458`、`cape-gt`、`gravel-rs`（直接引用 `public/horizon/` GLB，复用本地 Draco 解码器）及展品 `signature-pen`（零伍 · 直液式精密签字笔）。
  - **Khronos 车模**：`car-concept` 和 `toy-car` 按需加载 `public/models/cars/` 的原始 GLB。查看器提供室内环境反射，授权与署名见 [资产清单](./public/models/cars/ASSETS.md)。
  - **外卖记账工作台 v2 全面重构（[`takeout.html`](./takeout.html) / `src/pages/takeout/*` / [`functions/api/takeout.ts`](./functions/api/takeout.ts)）**：全面升级为全站统一 Claude Editorial 暖纸/暖炭黑响应式双栏工作台（移除旧 500px 手机壳样式），点餐台支持页头一键切换「**纸感清单**（默认无卡片 1px 细线双列清单）」与「**平台点餐**（店铺门头 + 左竖排分类滚动联动 + 右分组餐品卡片 + 原地 `−/+` 步进器与选规格角标 + 移动端黑金/赤陶悬浮购物车胶囊与上拉抽屉）」两套 UI；内置「沙县小吃」「馍到 · 脆皮肉夹馍」与「1991 韩式炸鸡」（5 分类 65 道菜品，含单点/套餐/每日特价/饮品，`migrate.ts` 自动补齐，11 种酱粉口味写入店铺备注）完整菜单并支持多店铺菜谱完整增删改与自由记一笔、同日多餐次/拼单批次（`OrderBatch`）、打包费+配送费按人数平摊与满减按原价占比分摊（支持填实付总额反推与最大余额法分位尾差对齐）、「自己」固定垫付自动免催收且独立统计个人月开销、双微信文案（给店家合并下单 vs 给群友分账）及 **5 类导出文案自定义模板系统**（`export-templates.ts` / `export-template-modal.ts`，支持显示开关、标题/元信息/分隔线/行模板/结尾话术与 `{{变量}}` 快捷插入、实时预览、恢复默认，随 D1 `takeout_ledger` 云同步与 JSON 备份）、按人/按单/按日期段结清与月度日历统计；后端升级至 Cloudflare D1 `takeout_ledger` 快照同步（`revision` 记录版本），支持旧 KV 迁移。
  - **方块世界多人共创体素沙盒（[`voxel.html`](./voxel.html) / [前端](./src/pages/voxel/) / [API](./functions/api/voxel.ts)）**：全屏开场从当前世界出生点上方展示可拖动的日落全景。根页面、舞台和游戏区域同步占满动态视口，旋转屏幕后在渲染帧内更新画布。菜单使用本地 Fusion Pixel 12px、程序生成的灰石纹理和像素方格物品栏。桌面鼠标锁定，触屏方向盘与拖动视角，均支持暂停、飞行、建造、视距与灵敏度设置。Three.js 按帧率自适应分辨率与阴影，保留区块、昼夜、手持方块、准星与 F3 信息。支持放置预览、64 步撤销/重做和本地快捷栏。公共世界保留 `?world=` 分享、蓝图导出、管理员保护及无 D1 时的本地存档。
  - **签名展板无限画布（[`sign.html`](./sign.html) / `src/pages/sign/*` / [`functions/api/sign.ts`](./functions/api/sign.ts)）**：在侧边栏「04 游乐场」与 `⌘K` 全局命令面板新增全站共享单画布无限矢量签名墙；支持钢笔（速度+压感动态出锋）/ 马克笔 / 荧光笔三笔刷、自适应明暗主题反色主墨与 5 组色板+自选色、点阵/方格/纯白三底纹、视锥包围盒裁剪渲染与高 DPR 自适应、指针为中心滚轮缩放 + 空格/中键/右键拖移 + 移动端单指书写/双指缩放防误触撤点、可折叠交互式雷达缩略图、一键回原点/全览墨迹/`?x=&y=&z=` 分享视角链接/PNG 导出与跨端沉浸全屏；完全开放公共整笔橡皮擦与本地撤销/重做（可跨云端恢复被擦笔迹），并通过 Cloudflare D1 `sign_board_meta` + `sign_strokes` 实现 400ms 防抖批量 `put/delete` 与 3.5 秒 `deletedIds` 墓碑增量同步（支持管理员一键锁定只读展览、清空并递增 `epoch` 通知全端重置、导出完整 JSON 备份及无 D1 离线降级）。
  - **地平线 · 潮汐海岸与车库选图选车**：第二条原创赛道「潮汐海岸」（约 3.85 km、7 赛段、14 检查点、海桥/海底隧道/灯塔等 5 地标、2 测速区、清晨海岸天空）与两辆原创车「岬湾 GT」（极速 +3.8%）「砾石 RS」（加速 +4.2%、转向 +4.8%、路肩阻力低）。车库为透视展示抽屉，开场菜单可快速切换并直接发车，暂停中切换会结束当前圈并重置。排行榜可切换赛道并显示「车型 · 调校」。
  - **地平线 · 暮光湖环线（[`horizon.html`](./horizon.html) / [`src/pages/horizon/`](./src/pages/horizon/)）**：独立全屏式实景开场，支持车漆预览、4 套调校、7 种车色和 5 种轮毂颜色。Three.js 加载本地 458 GLB，分层山景、湖湾半岛、分区实例化树林、W 型护栏、红白路肩和弯道刹车牌覆盖约 3.67 km 的八赛段环线。远近追尾和引擎盖三视角，发车倒计时、分段计时进度、暂停与完赛菜单。保留自由漫游、风景传送、幽灵车、漂移、氮气、测速和 D1 三项排行榜。
  - **驾驶与多端适配**：[`race.ts`](./src/pages/horizon/race.ts) 维护 60 Hz 固定物理步长、计时与赛段顺序、自动画质。按设备和实测帧耗切换渲染分辨率、阴影与远景树木；也可手动指定低、中、高档。辅助转向、幽灵车、音效和画质偏好保存在本机。新增 [`horizon-race.test.ts`](./tests/horizon-race.test.ts) 验证暂停时间、跨帧率物理、投影连续性、模拟完整圈、跳段与画质调节。
- **待收尾 / 可选清理事项**：
  1. **仓库内历史遗留冗余资产（非功能阻塞，但可择机清理）**：
     - [`src/styles/index.css`](./src/styles/index.css#L974-L1229) 末尾仍残留约 250 行旧版游乐场（`.g2048-*`、`.puzzle-*`、`.memory-*`）CSS 样式；游乐场已独立使用 [`src/styles/games.css`](./src/styles/games.css)。
     - [`public/left_avatar.png`](./public/left_avatar.png) 与 [`public/right_avatar.jpg`](./public/right_avatar.jpg) 在移除首页左上角头像后已无任何引用（[`OIP-C.jpg`](./public/OIP-C.jpg) 仍作为全站 favicon 使用，不可删除）。
  2. **运维排障速查**：
     - **接口返回 503**：按具体路由检查依赖的绑定、环境变量与部署状态。
     - **构建后静态图或 JSON 404**：静态图片须置于 `public/`；JSON 数据须列入 [`vite.config.ts`](./vite.config.ts#L5) 的 `DATA_ASSETS`。
     - **iPhone 视频无画面或无法拖拽**：检查 `/api/video` 是否返回 `206 Partial Content` 与 `Cache-Control: no-store`。
     - **Clash 状态长期离线**：检查 PC 端守护进程运行状态与心跳上报。

---

## 5. 核心逻辑与高风险避坑指南

### 画室上线与回归（NexGPU / 通用云端 GPU 双模式）

- **Drive 模型传输**：`agent.py` 通过 `worker_models` 请求模型，按 ID、修改时间和大小隔离 `*.drive.part`。同一版本重试或重启时提交 offset 和 modifiedTime，Pages 在原会话与目录权限校验后向 Drive 请求 Range。仅在 206 范围完全匹配时追加，200 从头写，长度与目录一致才改名。旧版无版本标识的 .part 不复用。连接器、Pages 需配套更新。
- **排障**：终端打印等待响应、进度、速率、下载完成、软链接和引擎刷新结果。管理员心跳保留下载进度。Quick Tunnel 创建 429 影响原生界面访问，不能据此判断模型下载失败。检查最后心跳时间、模型目录文件增长及剩余空间。更新后重新签发命令，避免分享含令牌的终端截图。

- **双模式接入**：
  - **`direct` 直连地址模式**：管理员在控制台填写远端公网地址（如 `http://IP:9000` 或 `https://...`，支持可选 Basic `user:pass` / Bearer Token 存入 `sd_secrets.direct_auth`）。后端 `sd-direct.ts` 内置 SSRF 校验（禁止 localhost、内网 IP 与元数据地址），直接调用 ComfyUI（异步 `/prompt` + `/history` + `/view`）或 SD WebUI Forge（`/sdapi/v1/{txt2img|img2img}`）。HTTP 直连地址在 HTTPS 画室页面中**禁止内嵌 `<iframe>`**（Mixed Content 保护），仅提供新窗口打开。
  - **`agent` 安全连接器模式**：管理员点击「签发令牌并生成启动命令」，在 NexGPU 网页终端运行一行命令拉取 [`public/studio/agent.py`](./public/studio/agent.py)。连接器优先自动检测并无损接管本机已运行的 ComfyUI/Forge（含 NexGPU/Vast 镜像内部免密端口 `18188` / `17860` 及 JSON 响应校验，退出时不终止被接管进程），未检测到时自动避开已占用端口并在持久化目录部署启动（优先复用 `/workspace` 预置模型目录，直链下载支持 HTTP `Range` 断点续传、10 次重试与 `hf-mirror.com` 自动回退）；同时自动发现本地模型并上报 `remote_models`。
- **计费与销毁提醒**：NexGPU 等按小时计费 GPU **停机仍收取数据盘存储费**，只有销毁实例才完全停止计费。管理员专属 `#adminBillingBar` 展示本次会话在线计时、按 `hourly_rate` / `billing_currency` 的费用估算以及 `console_url` 快捷入口；默认 `idle_action` 为 `"keep"`（也支持 `"close_tunnel"` 与 `"stop_agent"`）。
- **正式 Worker 中转**：与 Pages 分开部署。仓库根目录分别执行 `npx wrangler deploy -c workers/studio/forge.jsonc` 和 `npx wrangler deploy -c workers/studio/comfyui.jsonc`。绑定名 `HUB`，分别使用 `cenj-forge` 和 `cenj-comfyui`，域名后缀 `cenjing.workers.dev`。变更域名时同步更新 [`public/studio/agent.py`](./public/studio/agent.py) 和 [`functions/api/sd.ts`](./functions/api/sd.ts) 白名单。
- D1 自动补齐 `sd_config`（`provider_mode`、`direct_url`、`hourly_rate`、`billing_currency`、`console_url`、`public_models`、`idle_action`、`relay_mode` 等）、`sd_worker.remote_models_json` 与 `sd_jobs`（`checkpoint`、`remote_id`）。原生开关开启时，`auto` 优先中转，首次等待 15 秒后可回退 Quick Tunnel；`relay`、`quick` 强制指定线路。Worker 通过 Pages 的 `worker_relay` 验证当前会话凭据（24h 有效期），浏览器用管理员获取的片段密钥换取 1 小时 Cookie。上传上限 32 MiB，普通请求超时 10 分钟。禁止公开分享原生链接。

1. 暂停旧连接器并等待任务结束。使用 Apps Script 桥的站点需保留现有密钥，将原脚本的 `doGet(e)` 改为 `doPost(e)`，在管理部署中选择原部署并发布新版本以保留 URL。参考 [gdrive_bridge.gs](./scripts/gdrive_bridge.gs)。建议使用独立的 Drive 账号和不对外共享的目录，禁止把密钥提交到 Git。
2. 部署站点后，首次请求自动补齐 D1 字段。历史作品默认为公开，改私密无法收回外部已有副本。管理员密码换取 1 小时 HttpOnly 会话，EdgeOne 只对画室路由转发该 Cookie。私密作品连提交者也需管理员会话才能看。旧版画廊副本独立存在，新收录引用画室原图，改私密前先移除画廊引用。
3. 配置算力中可检测 Drive 或一键测速远端节点读取模型列表；管理员勾选 `public_models` 后，访客创作台将显示「切换底模」下拉框，服务端严格校验仅允许使用白名单内底模。`loras/` / `vae/` / `controlnet/` 辅助模型仍由 `aux_models` 控制。
4. 初始上限为每浏览器 5 个、全站 20 个任务，均含运行中。`agent` 模式下连接器心跳过期 95 秒或任务进度超时 150 秒后恢复；`direct` 模式下 `lease LIKE 'direct%'` 仅在 `last_progress < now - 180000` 或 `started_at < now - 900000` 时超时回收。Drive 写入失败先重试并暂存 D1，后续状态查询触发补传。
5. `agent` 模式双引擎使用 GPU 0 跑 Forge、GPU 1 跑 ComfyUI；站内队列和主引擎共享显卡。只有管理员能取两个授权地址，站内嵌入只允许 `https://web-cenj.pages.dev`，通过分区 Cookie 验证。独立窗口使用 Strict Cookie，认证有效期 1 小时。Python 3.12+ 环境下 Forge 自动使用 `uv` 创建 Python 3.10 隔离环境。
6. `worker_native` 仅允许连接器调用。Drive 的 `native/` 保存默认输出目录图片（PNG、JPEG、WebP，每张最多 12 MiB，按内容去重）和每引擎最多 4 MiB 的 JSON 设置快照。约每 15 秒检查，正常退出前再同步。请勿把密钥写进工作流，不要共享目录。
7. 在 NexGPU 实机验证：`direct` 模式（绑定 `0.0.0.0` 备用端口 `9000–9009`）ComfyUI / Forge 测速、生图与远程取消；`agent` 模式自动接管已有进程与模型自动发现、退出时不杀原进程；测试完毕后在控制台**销毁实例**以停止存储计费。

**双站部署**：保持 EdgeOne 上游固定为 Cloudflare 源站，避免转回自身。变更请求头时同步检查 CORS 白名单与代理。不要自动重试写操作。

1. **首页专属窄栏 vs 子页标准布局的强耦合（`data-active-page="index"`）**
   - **约束文件**：[`src/core/shell.ts`](./src/core/shell.ts#L74-L165)、[`src/styles/shell.css`](./src/styles/shell.css#L14-L68)。
   - **机制说明**：只有当 `activePage === "index"` 时，手机端（`< 920px`）才渲染左侧 `52px` 细长图标窄栏且不渲染 `#mobileMenuBtn`，并将 `.mobile-topbar` 的 `left` 偏移到窄栏右侧；也只有首页才读取 `cenj_sidebar_expanded`（默认收起），其他使用外壳的子页读取 `cenj_sidebar_collapsed`（默认展开）。
   - **避坑**：切勿在修改 [`shell.css`](./src/styles/shell.css) 时去掉 `body[data-active-page="index"]` 限定，否则会直接导致 [`takeout.html`](./takeout.html) 底部 `.tab-bar` 或 [`vocab.html`](./vocab.html) 吸顶搜索栏在手机端被左侧窄栏遮挡。

2. **首页点赞按钮跨断点 DOM 物理迁移（`syncLikeButtonSlot`）**
   - **约束文件**：[`src/pages/index/main.ts`](./src/pages/index/main.ts#L11-L27)。
   - **机制说明**：由于 `<920px` 时 `.workspace-topbar` 被 `display: none` 隐藏，`syncLikeButtonSlot()` 会监听 `matchMedia("(max-width: 919px)")` 把真实 DOM 节点 `#likeBtn` 在 `.workspace-topbar .topbar-actions` 与 `#mobileTopBar .mobile-topbar-right` 之间物理搬移（而非克隆两份按钮导致计数器或事件失步）。
   - **避坑**：若调整窗口大小从移动端切回桌面端，`desktopActions.append(likeBtn)` 会将 `#likeBtn` 放到主题切换按钮之后；若改动此处按钮顺序或结构，需保持 `#likeBtn` 与 `#likeCount` ID 唯一，并注意在 `initAppShell()` **之后** 调用搬移逻辑。

3. **系统主题自动同步与 `<head>` 内联防闪脚本的一致性**
   - **约束文件**：[`src/core/theme.ts`](./src/core/theme.ts#L44-L108) 及 14 个使用外壳的 `*.html` 头部内联 `<script>`。
   - **机制说明**：
     - 每次手动点击切换主题，若目标主题恰好等于当前系统主题（`getSystemTheme()`），`toggleTheme()` 会主动执行 `removeStorageItem("cenj_theme_v1")` 解除手动覆盖，之后即重新自动跟随系统切换。
     - `initThemeToggle()` 额外监听了 `pageshow`、`focus`、`visibilitychange` 与跨标签页 `storage` 事件，专门解决 iOS Safari 锁屏/后台挂起时不触发 `MediaQueryList.change` 的问题。
   - **避坑**：不要在 `toggleTheme()` 里无条件写入 `localStorage`；同时 14 个使用外壳的 HTML 头部内联脚本读取的 Key（`cenj_theme_v1`）与颜色值（`#faf9f5` / `#262624`）必须与 [`theme.ts`](./src/core/theme.ts) 保持完全一致。

4. **隐藏指令的严格静默策略（`/bill`、`/msg`、`/clash`、`/key`）**
   - **约束文件**：[`src/core/nav-config.ts`](./src/core/nav-config.ts#L402-L406)、[`src/core/command-palette.ts`](./src/core/command-palette.ts#L377)。
   - **机制说明**：`matchSlashCommands(query)` 使用精确全等 `cmd.command.toLowerCase() === raw`；同时 `command-palette.ts` 标记了 `isHiddenSlash: true` 的条目，**禁止写入 `cenj_cmd_recent_v1` 最近使用历史**，也禁止在 `>` 命令模式列表中出现。
   - **避坑**：不要把 `matchSlashCommands` 改回 `startsWith` 或在 `raw === "/"` 时返回全部指令，也不要在首页提示、placeholder、空状态或 `recentIds` 中泄露这四个路径或命令。

5. **Vite MPA 与 Biome 检查边界**
   - **约束文件**：[`vite.config.ts`](./vite.config.ts)、[`biome.json`](./biome.json)。
   - **机制说明**：
     - Vite 只打包 HTML 引用的模块及 `public/` 下静态文件；`data/*.json` 通过 `vite.config.ts` 内 `dataAssetsPlugin()` 在 dev 中拦截提供并在 build 后拷贝至 `dist/data/`。
     - [`biome.json`](./biome.json#L22) 开启了 `recommended` 规则（禁止 `.forEach()`，需使用 `for...of`；禁止无插值模板字符串），且明确忽略了 `*.html`、`scripts`、`data`、`public`。
     - 若新增测试文件涉及 Cloudflare Workers 全局类型（如 `functions/` 后端逻辑），命名必须匹配 [`tsconfig.functions.json`](./tsconfig.functions.json#L19) 的 `tests/functions-*.test.ts`，否则前端 [`tsconfig.json`](./tsconfig.json) 会报类型缺失错误。

6. **游乐场多入口与侧栏高亮联动**
   - **约束文件**：[`src/core/nav-config.ts`](./src/core/nav-config.ts#L127-L158)、[`src/pages/games/games.ts`](./src/pages/games/games.ts#L50-L82)、[`src/pages/games/main.ts`](./src/pages/games/main.ts#L7-L17)。
   - **机制说明**：侧边栏 `04 游乐场` 下三个子项指向同一个 HTML（`./games.html?tab=2048|puzzle|memory`），页面内切换 Tab 时通过 `history.replaceState` 同步 URL 并手动更新 `.app-nav-link[data-nav-id]` 的 `.active` 类名。

7. **地平线全屏与比赛状态**
   - 外壳仍执行初始化，地平线与方块世界分别通过页面专用样式隐藏常驻导航，保留返回首页入口。避免全局修改 `shell.css`。手机横竖屏均须预留 HUD 与触屏操控区域。
   - 由 `RaceClock` 排除倒计时和暂停时长。物理沿道路相邻线段投影，按固定步进更新，再插值渲染。只在计时赛按顺序通过全部赛段且正向冲线时记录圈速；传送进入漫游，不提交该圈。圈速与幽灵轨迹依赖同一路线，改动控制点时须考虑历史记录兼容。
   - **多赛道**：赛道数据全部在 [`world-data.ts`](./src/pages/horizon/world-data.ts) 的 `HorizonTrackData`（`TWILIGHT_LAKE_TRACK` v2、`TIDAL_COAST_TRACK` v1）。`queryClosestRoad` / `queryGround` / `getRoadSampleAt` / `getDefaultSpawn` 都要传 track；`queryGround` 依赖 `track.id` 区分海岸高度场。改动任一赛道的控制点、赛段或检查点**必须递增该赛道 `version`**，幽灵与最佳成绩的本地键含版本号，旧版会被自然隔离。`race.ts` 的 `CheckpointProgress` 按赛道动态检查点顺序通过，并带防抄近道/倒车检测，不要退回固定 12 点（暮光湖 12 点，潮汐海岸 14 点）。
   - **赛道与车模解耦**：`track_id`、`model_id` 相互独立。车型差异只在 [`cars.ts`](./src/pages/horizon/cars.ts) 的 `HORIZON_MODELS` 以小幅系数（±3–5%）体现，经 `resolveEffectiveCarSpec` 与调校相乘；458 为 1.0x 基线。新车 GLB 的轮子节点位于轴心，`wheelBaseRotX=0`；`ferrari.glb` 为 `-π/2`。`scene.ts` 的 `loadVehicleModel` 以最后一次请求为准。加载占位车时 `getLoadedModelId()` 返回 null，重试需要重新加载 GLB。计时赛恢复时 `setGhostModel` 使用最佳圈的 `modelId`，旧记录默认 458。同车型只共享几何，异车型按需加载。切图和退出要使迟到的回放请求失效。
   - **展厅车型**：`car_concept`、`toy_car` 在展厅和地平线共用 `public/models/cars/` 原始 GLB。地平线的 `exhibit-cars.ts` 校正概念车轮轴，把 Toy Car 的轮胎和轮盖从合并网格中拆成轮组并移除展示底布。两个车型使用原涂装，换色控件只在支持独立车漆的车型显示。车型 ID 由 `shared/types.ts` 同时提供给车库 URL、回放与排行榜。
   - **本地存档键**：暮光湖仍用 `cenj_horizon_best_v2` 等旧键；新赛道为 `cenj_horizon_{best|ghost|landmarks}_<trackId>_v<version>`。车库偏好含 trackId/modelId，缺失时回退 `twilight_lake` + `ferrari_458`。URL `?track=tidal_coast&model=cape_gt` 可直达。
   - **车库展示 CSS**：车库为桌面左抽屉 / 竖屏手机底部抽屉。[`horizon.css`](./src/styles/horizon.css) 必须保留 `.hz-garage-showcase, .hz-garage-showcase * { box-sizing: border-box }`，否则 390 px 竖屏抽屉溢出，`×` 与返回按钮被裁切（修复已构建通过，**未在浏览器复测**）。
   - **车模再生成**：`blender -b -P scripts/build_horizon_cars.py`（Blender 4.0 + `python3-numpy`）输出 `public/horizon/{cape_gt,gravel_rs}.glb`；许可与来源见 [`public/horizon/ASSETS.md`](./public/horizon/ASSETS.md)。Blender 无头无法导入 Draco 压缩的 `ferrari.glb`，校验 GLB 结构请直接解析 JSON chunk。
   - **排行榜**：`/api/horizon?track=` 按赛道分榜，每（赛道，类别）裁剪前 50；无效 `trackId` 返回 400。D1 `horizon_scores` 由 `ensureHorizonTables` 幂等 `ALTER TABLE` 增加 `track_id`（默认 `twilight_lake`）与 `model_id`（默认 `ferrari_458`），不改动已有数据。

8. **方块世界状态和增量同步**
   - `voxel.html` 的 `html.voxel-page` 使用动态视口高度。`voxel.css` 需覆盖 `shell.css` 为隐藏导航设置的强制内边距，使 body、main、游戏区域都拥有完整高度。仅设置内部画布固定定位会使手机端 main 高度为 0，body 只剩顶栏预留空间。
   - `main.ts` 统一切换全景、游玩和暂停。菜单和弹窗阻断角色输入，释放鼠标锁定并重置摇杆。全景只改变显示效果，不改玩家位置、游戏时间或地形。保持种子算法、方块 ID 和离线存档键兼容。
   - `builder.ts` 的历史仅限本次会话当前世界。重载清空历史，收到不同的远端方块时移除该坐标的记录。重做和撤销都要走只读、碰撞、当前值检查与正常提交路径。
   - `sync.ts` 继续使用 500ms 防抖、每批最多 100 块、3.5 秒轮询。写入回复中的版本不能直接推进增量读取游标，以免漏读其他玩家的提交。切换世界或发起新编辑后丢弃过期的轮询响应。

---

## 6. 给下一个 Agent 的首步行动指令

连接器就绪后超过 95 秒未上报心跳，需重新签发命令并在原实例执行。检查终端 Cloudflare Worker Relay connected 和画室原生入口，已识别的模型无需重复下载。

AI 画室已重构为 NexGPU / 通用云端 GPU 双模式架构（`direct` 直连地址 + `agent` 安全连接器）。按第 5 节「画室上线与回归」部署站点后，在真实 NexGPU 实例上验证两种模式，测试结束后记得销毁实例停止存储计费。

更换展厅源 GLB 时，先确认概念车的轮组节点和玩具车的网格划分仍匹配，再检查朝向、四轮着地与车库、赛道显示。

接手赛车美术返工时，先读 [Gemini Carbon 任务书](./docs/Gemini-Carbon-Horizon.md)，对照车库和港口截图分段验收，用同车、同机位比较暮光湖环线和潮汐海岸的完整圈。改动 GLB 后运行 `tests/horizon-models.test.ts`，并在浏览器复核慢加载切车、断网重试、跨车型幽灵回放。

双站回归检查：对比 `cenjing.edgeone.dev` 和 `web-cenj.pages.dev` 的 `/api/click`、`/api/voxel?action=worlds`、`/api/pan` 业务结果。仅看 HTTP 200 无法发现 `local_only` 或未绑定数据库。

方块世界回归检查：用手机深色模式从 390×660 切换到 390×742、844×339，检查根元素、body、main、游戏容器和画布均占满可见区域，菜单、物品栏、进入和暂停可操作。

### 建议推进路线
1. **第一阶段：先拉取并核验 `main` 最新状态** → 确认工作区与 `npm run check` 全绿，核对 `HANDOFF.md` 与 [`AGENTS.md`](./AGENTS.md)。
2. **第二阶段（可选清理与文档对齐）**：清理 `index.css` 残留游乐场样式、`public/` 中未引用的双头像图，并同步更新 `HANDOFF.md`。
3. **第三阶段：按用户新需求迭代**（优先修改对应 `src/pages/<page>/*` 或 `functions/api/*`，每次改动必须运行 `npm run format && npm run check` 并同步更新本 `HANDOFF.md`）。

### 接手后第一条应执行的检查命令
```bash
git status && git log -n 5 --oneline && npm run check
```
- 期望结果：`working tree clean`，处于 `main` 最新合并提交，且 `npm run check`（Biome lint、前后端 `tsc`、Vitest 30 文件 172 用例、Vite MPA 打包）全部退出码 `0`。
- 若准备验证受保护服务端接口（如 `/api/auth`、`/api/pan-keys`），请先确认运行环境中是否已准备好 `.dev.vars` 或 Cloudflare Pages Secrets 与 D1/KV 绑定。
