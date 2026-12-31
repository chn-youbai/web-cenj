# Web-Cenj 项目交接

**核对基准**　2026-12-31，在 `main` 的 [97d2da2](https://github.com/chn-youbai/web-cenj/commit/97d2da2) 基础上新增外卖单道菜均摊。新接手时用 Git 核对当前分支与提交。协作规则见 [AGENTS.md](./AGENTS.md)。

**最近变更**　购物车点「拼菜」，勾选其他订餐人可预览并保存均摊。商家按原份数出单，每人单独记账和结清。取消勾选全部拼菜人即可恢复单人计费。

**验证范围**　外卖使用本地测试数据，拦截云端请求。未测真机或生产账本写入。历史验证见第 4、5 节。

**优先注意**　隐藏命令只影响导航。部分接口不校验访问密码，详见第 3 节。词库脚本可能清空已有数据，本地初始化请使用全新的本地库。

## 1. 架构与请求路径

1. [Vite 配置](./vite.config.ts) 注册 17 个 HTML 入口。15 个常规页面在 HTML 头部预置主题，随后调用 [initAppShell](./src/core/shell.ts) 初始化导航、主题和命令面板。另两个入口是兼容跳转页 `upload.html` 和直载 [car-viewer.ts](./src/pages/models/car-viewer.ts) 的独立展台。
2. 各页用 TypeScript 和 CSS 管理交互。菜单由 [nav-config.ts](./src/core/nav-config.ts) 定义，5 组共 13 个可见项，三个小游戏共用一个 HTML。[shared/types.ts](./shared/types.ts) 提供公共类型，部分页面另有本地类型。
3. Cloudflare Pages 托管 `dist/` 和 Pages Functions。EdgeOne 托管同一前端，[代理](./edge-functions/api/%5B%5Bpath%5D%5D.ts)把普通 API 发往固定的 Cloudflare 地址。两站共享后端绑定，IndexedDB、localStorage 和会话按来源隔离。
4. [全局中间件](./functions/_middleware.ts)处理预检和 API 异常。权限由路由判断。`functions/api/` 有 30 个路由文件，含一个 404 兜底，WebDAV 在 [functions/dav/](./functions/dav/)。
5. D1 保存核心数据。KV 用于点赞降级、外卖旧账迁移、镜像和无 DB 时的降级。网盘和画廊还用 GitHub Releases，画室可用 Google Drive。Forge 与 ComfyUI 的原生中转 Worker 独立部署。

## 2. 关键目录与核心文件地图

```text
web-cenj/
├── index.html                    # 首页工作台（太阳时段问候 + 点赞计数 + Omnibox 搜索/隐藏指令入口）
├── vocab.html                    # 英语查词与词根词族系统（11,160+ 词）
├── recite.html                   # 高考 2050 核心词速记卡（云同步 + 测验）
├── gallery.html                  # 统一视界画廊（航拍默认相册 + 照片/视频分级直传 + 缩略图/封面 + 缩放灯箱）
├── studio.html                   # AI 画室（云端 GPU · 直连地址 / 安全连接器双模式 · ComfyUI / SD Forge 生图工坊）
├── upload.html                   # 兼容重定向页（自动跳转 ./gallery.html?upload=1）
├── pan.html                      # 云端文件库网盘（分级上传/下载、公开私密双模式、在线预览）
├── games.html                    # 独立摸鱼游乐场（2048 / 航拍拼图 / 记忆翻卡，支持 ?tab=）
├── car-viewer.html               # 赛车模型独立展台（GLB、Draco、旋转缩放）
├── models.html                   # 3D 展厅（Three.js 多文件模型独立展台，?model= 切换 + 一键全屏）
├── voxel.html                    # 方块世界（Three.js 第一人称多人共创体素沙盒，D1 增量云同步 + 昼夜光影）
├── sign.html                     # 签名展板（全站共享无限矢量画布签名墙，D1 增量同步 + 开放整笔橡皮擦）
├── horizon.html                  # 地平线（Three.js 暮光湖环线 + 潮汐海岸双赛道、5 辆车模、车库选图选车，漂移/测速/环道计时赛 + D1 分赛道排行榜）
├── takeout.html                  # [隐藏] 多店铺外卖记账助手（/bill）
├── board.html                    # [隐藏] 留言板（/msg）
├── clash.html                    # [隐藏] Windows PC Clash Verge 远程控台（/clash）
├── key.html                      # [隐藏] 订阅、临时链接与共享账号管理（/key）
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
│   ├── pages/                    # 各页面独立交互模块，独立车模查看器在 models/ 下
│   │   ├── index/                # main.ts, omnibox.ts（6 时段日出日落问候+即时查词）, likes.ts, fx.ts（USD/CNY 汇率胶囊与双向换算）
│   │   ├── games/                # main.ts, games.ts（Tab 与侧栏同步）, records.ts（本地+云端纪录）, game-2048.ts, game-puzzle.ts, game-memory.ts
│   │   ├── models/               # main.ts, manifest.ts, car-viewer.ts（展厅清单、切换与赛车模型展台）
│   │   ├── voxel/                # main.ts, blocks.ts, noise.ts, atlas.ts, world.ts, mesher.ts, raycast.ts, physics.ts, sky.ts, particles.ts, hand.ts, builder.ts, controls.ts, renderer.ts, sync.ts
│   │   ├── sign/                 # main.ts, stroke-math.ts, canvas-renderer.ts, sync.ts（无限画布签名展板与 D1 增量同步）
│   │   ├── horizon/              # main.ts, cars.ts, exhibit-cars.ts, world-data.ts, physics.ts, race.ts, textures.ts, scene.ts, coast.ts, hud.ts, audio.ts, leaderboard.ts（地平线：多赛道数据 world-data.ts、车型/调校 cars.ts、场景与车库展示 scene.ts）
│   │   ├── vocab/                # main.ts, search.ts, derivatives.ts, word-knowledge.ts, idb.ts, csv.ts, render.ts, types.ts
│   │   ├── recite/               # main.ts, engine.ts, raw-words.ts, phrases-dict.ts, idb.ts, sync.ts, render.ts, types.ts
│   │   ├── gallery/              # main.ts, utils.ts（双上传/缩略图/封面）, photos.ts（121 张图库清单）, lightbox.ts（缩放灯箱）
│   │   ├── studio/               # main.ts（AI 画室：双模式控制台、计费提醒条、底模白名单切换、HTTP Mixed Content 保护、实时队列、作品灯箱）
│   │   ├── upload/               # main.ts（重定向 ./gallery.html?upload=1）
│   │   ├── pan/                  # main.ts, utils.ts, zip.ts（云端文件库分级上传/预览/公开私密控制/批量管理与ZIP打包）
│   │   ├── takeout/              # main.ts, migrate.ts, settlement.ts, cloud-sync.ts, menu-data.ts, modals.ts, export-templates.ts, export-template-modal.ts, store.ts, render.ts, types.ts
│   │   ├── board/                # main.ts, identity.ts, messages.ts
│   │   ├── key/                  # main.ts（订阅管理与二维码）
│   │   └── clash/                # main.ts, api.ts, auth.ts, renderers.ts
│   │
│   └── styles/                   # base.css + shell.css + 各页面独立 CSS（含 studio.css、voxel.css、sign.css、horizon.css）
│
├── edge-functions/api/[[path]].ts # EdgeOne 同源 API 转发入口
├── functions/                    # Cloudflare Pages Functions 边缘后端
│   ├── _middleware.ts            # CORS 预检与 /api/* 异常统一 JSON 兜底
│   ├── _lib/                     # auth.ts, db.ts, revision-page.ts, env.ts, gdrive.ts, http.ts, studio.ts, sd-direct.ts, sd-session.ts, pan-auth.ts, pan-storage.ts
│   ├── dav/                      # [[path]].ts（标准 WebDAV 服务端 /dav/public/ & /dav/private/）
│   └── api/                      # auth, board, clash, click, derivatives, download, game-records, horizon, media, media-file,
│                                 # pan, pan-clips, pan-file, pan-keys, pan-raw/[[path]], recite-sync, recite-vocab, sd, sd-image,
│                                 # sign, sub, sub-links, subscription, takeout, upload-asset, video, videos, vocab, voxel, [[catchall]]
│
├── docs/Gemini-Carbon-Horizon.md  # Carbon 返工任务书（岬湾 GT、砾石 RS、潮汐海岸）
├── docs/horizon/                 # 首版截图、coast-review.md 场景回归与 tidal-comparison.jpg 五段对照
├── data/
│   ├── schema.sql                # D1 7 张表建表 SQL
│   ├── vocab.json                # 1.1 万词离线词库（dev 提供 /data/，构建拷贝到 dist/data/）
│   ├── gaokao_2050.json          # 高考 2050 词库 JSON
│   ├── root_families.json        # 同根词族映射
│   └── csv/                      # 原始课本 CSV 与说明（data/csv/README.md）
│
├── workers/studio/               # index.js 中转实现，forge.jsonc 和 comfyui.jsonc 分别部署
├── scripts/                      # Python 词库处理、照片清单与 D1 同步工具。gdrive_bridge.gs / gdrive_oauth_helper.py。build_horizon_cars.py（Blender 生成地平线新车模）
│   └── relay-lab/                # 独立通信实验，非生产 Worker
├── tests/                        # studio_worker_test.py 和 Vitest 单元测试（含 functions-sd.test.ts、studio-relay.test.js、coediting.test.ts、functions-coediting.test.ts、共享 SQLite 工具 functions-d1.ts、edgeone.test.ts、voxel-builder.test.ts、horizon-race.test.ts、horizon-physics.test.ts、horizon-models.test.ts、functions-horizon.test.ts、sign-math.test.ts 等）
├── vite.config.ts                # 17 入口 MPA 配置 + DATA_ASSETS 白名单 + /api & /dav 代理(8788)
├── wrangler.jsonc                # Pages 构建目录 dist + D1 (web-vocab-db) + KV (CLICKS_KV) 绑定配置
├── biome.json                    # Biome 规则（注意忽略了 *.html、scripts、data、public）
└── .env.example                  # 环境变量示例，请核对第 3 节和实际路由
```

## 3. 本地运行、数据与接口

### 本地检查

首次安装用 Node 24 和 `npm ci`，工具版本见 [package-lock.json](./package-lock.json)。`npm run check` 依次执行 Biome、前端与 Functions 的 TypeScript 检查、Vitest 和 Vite 构建。运行后会重建 `dist/`。修改代码后按 [AGENTS.md](./AGENTS.md) 执行 `npm run format && npm run check`，其中 format 会写文件。

```bash
npm ci
npm run check
# Python 3.11+，在独立虚拟环境安装依赖
python -m pip install aiohttp Pillow
python -B tests/studio_worker_test.py
```

Python 用例不在 npm 检查内。[Biome](./biome.json) 忽略 HTML、scripts、data 和 public。改动 HTML、移动交互或三维场景需另做浏览器验证。依赖 Workers 全局类型的后端测试命名为 `tests/functions-*.test.ts`，参见 [前端配置](./tsconfig.json) 与 [Functions 配置](./tsconfig.functions.json)。

### 本地启动

- 只看前端时运行 `npm run dev`。Vite 将 `/api`、`/dav` 代理到本机 8788，未启动后端时这些请求可能失败。
- 联调时按需准备本地绑定和 `.dev.vars`。先执行 `npm run build`，再执行 `npx wrangler pages dev dist --port 8788`。需要热更新时在另一个终端运行 Vite。避免在联调环境使用生产凭据。
- [Vite 插件](./vite.config.ts)只处理 `vocab.json`、`gaokao_2050.json`、`root_families.json`。其他静态资源见 `public/` 和 [缓存规则](./public/_headers)。

### D1 初始化和词库

[基础 SQL](./data/schema.sql) 只建 7 张表和索引。业务请求通过 [db.ts](./functions/_lib/db.ts) 按需建表、补列。不要仅凭 7 张表判定初始化失败。

下面的示例只供**全新、可丢弃的本地数据库**使用。生成 SQL 与导入 SQL 是两步。导入前先检查 SQL，生成的两个文件分别包含清空整张词表和词根表的语句。

```bash
npx wrangler d1 execute web-vocab-db --local --file=data/schema.sql
python scripts/seed_d1.py
# 确认本地目标可覆盖后，分别导入
npx wrangler d1 execute web-vocab-db --local --file=data/seed_textbook.sql
npx wrangler d1 execute web-vocab-db --local --file=data/seed_derivatives.sql
npx wrangler d1 execute web-vocab-db --local --command="SELECT (SELECT COUNT(*) FROM textbook_words) AS words, (SELECT COUNT(*) FROM word_derivatives) AS derivatives"
```

- 此提交在空白 SQLite 内存库中执行上述三份 SQL 后得到 11,160 条教材词和 6,472 条派生记录。该检查未连接 Cloudflare D1。更新源数据后重新核对行数。
- [seed_cet.py](./scripts/seed_cet.py) 依赖被 Git 忽略的 `data/cet4.json` 与 `data/cet6.json`（生成逻辑见 [fetch_and_prepare_cet.py](./scripts/fetch_and_prepare_cet.py)），内置远端写入和按书替换逻辑。[sync_d1.py](./scripts/sync_d1.py) 也有远端路径。两者不属于日常本地启动。生产操作须单独确认目标、备份和恢复方式。
- [verify_vocab.py](./scripts/verify_vocab.py) 仅检查旧版 HTML 特征并提取内联脚本，不能验证导入。修改教材 CSV 请看 [转换说明](./data/csv/README.md)。

| 模块 | D1 表 |
| --- | --- |
| 基础表 | textbook_words、word_derivatives、site_stats、videos、clash_control、recite_sync、guestbook_messages |
| 网盘 | pan_files、pan_blobs、pan_folders、pan_api_keys、pan_meta、pan_clips |
| 媒体 | media_items、media_blobs、media_thumbs、media_meta |
| 订阅及账本 | sub_temp_links、takeout_ledger |
| 游戏和展板 | voxel_worlds、voxel_blocks、game_records、sign_board_meta、sign_strokes、horizon_scores |
| 画室 | sd_config、sd_worker、sd_jobs、sd_image_blobs、sd_secrets、sd_sessions |

### 双站部署

Cloudflare Pages 以 [wrangler.jsonc](./wrangler.jsonc) 为绑定依据。EdgeOne 保留独立的 `edge-functions/`，上游固定为 Cloudflare，保留查询参数和允许的请求头，禁用共享缓存、自动跳转和写入重试。画室 Cookie 只允许在画室路由转发。

EdgeOne 对请求体与 WebDAV 方法有限制。网盘和图库上传、剪贴板图片及 WebDAV 地址通过 [storageOrigin](./shared/backend.ts) 直连 Cloudflare。加域名时核对主机名匹配、CORS、转发头与 [代理测试](./tests/edgeone.test.ts)。

### 环境变量和权限边界

[env.ts](./functions/_lib/env.ts) 列出绑定和可选变量，实际调用以各路由为准。[.env.example](./.env.example) 仅提供配置示例。密钥不写入 Git、交接记录或截图。

**访问边界（2026-12-28 确认保持现状）**　外卖账本和远程控制路由允许匿名读写。　[subscription.ts](./functions/api/subscription.ts) 的部分响应会带上已配置的共享账号凭据，路由本身没有访问密码校验。隐藏入口和设置旧版密码都无法提供这层保护。启用真实凭据前先确认部署侧访问控制。本文未检验线上凭据是否存在。

| 变量 / 绑定名 | 类型 | 用途说明 |
| :--- | :--- | :--- |
| `DB` | D1 Binding | 绑定 `web-vocab-db`（ID 见 [`wrangler.jsonc`](./wrangler.jsonc)），7 张表 SQL 见 [`data/schema.sql`](./data/schema.sql) |
| `TAKEOUT_KV` / `CLICKS_KV` | KV Binding | 仓库仅绑定 CLICKS_KV，账本优先复用它，兼容 TAKEOUT_KV |
| `ADMIN_PASSWORD` | Secret | 管理员密码（认证、词库维护、媒体管理、网盘管理、展板与世界管理等） |
| `ACCESS_PASSWORD` | Secret | 旧版访问密码，当前订阅路由未调用对应校验 |
| `CLASH_DAEMON_SECRET` | Secret | 旧版守护进程校验配置，当前 Clash 路由未调用对应校验 |
| `DJJC_TOKEN` | Secret | 顶级机场订阅 Token（D1 未存储 `djjc_config` 时使用） |
| `VPN07_EMAIL` / `VPN07_PASSWORD` | Secret | VPN07 登录凭据（优先环境变量，否则回退读取 D1 `vpn07_credentials`） |
| `BAJIE_DOMAIN` / `BAJIE_EMAIL` / `BAJIE_PASSWORD` | 变量 / Secret | 优先使用有效环境配置，缺失时从 D1 读取域名或账号密码对 |
| `APPLE_ID_EMAIL` / `APPLE_ID_PASSWORD` | Secret | 订阅模块使用的共享美区 Apple ID 账号密码 |
| `GITHUB_MEDIA_TOKEN` | Secret（可选） | 网盘与画廊等服务端访问 GitHub Releases 使用 |
| `SD_WORKER_SECRET` | Secret（可选） | 手动运行 `public/studio/agent.py` 时的固定通信密钥（仅当无会话哈希时接受固定密钥，默认用控制台签发的会话令牌） |
| `GDRIVE_BRIDGE_URL` / `GDRIVE_BRIDGE_SECRET` | Secret（可选，支持网页 D1 保存） | Google Apps Script 令牌桥 URL 与密钥（通过 POST 请求换取短期令牌，可在 `studio.html` 管理员后台直接填入 `sd_secrets`） |
| `GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET` / `GDRIVE_REFRESH_TOKEN` | Secret（可选） | Google Drive API v3 标准 OAuth 凭据（未配置令牌桥时作为备用） |
| `GDRIVE_ROOT_FOLDER_ID` | 变量（可选） | 根目录优先使用 D1 配置，其次读取环境变量，再回退到 [gdrive.ts](./functions/_lib/gdrive.ts) 默认值 |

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
| `/api/recite-sync` | `GET`, `POST` | 同步码标识数据，GET 校验格式，POST 无效时生成同步码 | 跨设备记忆标记与个性化设置云同步 |
| `/api/takeout` | `GET`, `POST` | 路由未校验访问密码 | D1 账本快照与版本号，兼容 KV 迁移、备份与降级 |
| `/api/videos` | `GET`, `POST`, `DELETE` | 写入/删除需 `ADMIN_PASSWORD` | 历史视频接口（向后兼容保留） |
| `/api/video` | `GET`, `HEAD` | 公开 | 历史视频流式透传（向后兼容保留） |
| `/api/upload-asset` | `POST` | 服务端或请求提供 GitHub Token | 历史视频直传接口（向后兼容保留） |
| `/api/media` | `GET`, `POST`, `PATCH`, `DELETE` | 公开浏览/上传。私密/编辑/删除需 `ADMIN_PASSWORD` | 统一视界画廊媒体库 CRUD、`≤20 MiB` D1 分块存储（`cf_d1`）、`>20 MiB` GitHub Releases 直传/80 MiB 分片（`v_media`）、缩略图/封面写入与旧 `videos` 无感迁移 |
| `/api/media-file` | `GET`, `HEAD` | 公开免密。私密需 `ADMIN_PASSWORD` | 画廊原图/缩略图/视频分级流式输出（支持 WebP 缩略图缓存、D1 分块流、GitHub 分片零内存拼接与 `Range 206`） |
| `/api/pan` | `GET`, `POST`, `PATCH`, `DELETE` | 公开浏览和上传，其他操作按管理员或 API Key 权限校验 | 文件及目录管理。网页默认 ≤20 MiB 存 D1，20–90 MiB 直传 GitHub Releases，更大文件使用外链。后端保留分片接口 |
| `/api/pan-keys` | `GET`, `POST`, `PATCH`, `DELETE` | `ADMIN_PASSWORD` | 管理网盘 API Key、权限及来源白名单 |
| `/api/pan-raw/*` | `GET`, `HEAD` | 公开文件免密，私密文件需读取和私密权限 | 按路径访问网盘文件 |
| `/api/pan-clips` | `GET`, `POST`, `DELETE` | 公开可看可发，管理员或带相应权限的 API Key 可管理 | 网盘临时共享剪切板：文本/代码/粘贴截图（D1 存储），支持有效期自动清理、阅后即焚一次性提取与管理员私密管理 |
| `/api/pan-file` | `GET`, `HEAD` | 公开免密。私密需读取和私密权限 | 网盘文件分级流式下载/在线预览（支持 D1 分块流、GitHub 分片零内存流式拼接与 `Range` 断点续传） |
| `/api/download` | `GET`, `HEAD` | 公开 | 历史预置安装包边缘流式直链下载（向后兼容保留） |
| `/api/subscription` | `GET`, `POST` | 路由未校验访问密码 | 机场流量查询（按请求判断 D1 缓存，TTL 24 小时）、VPN07 与八戒 V2Board 账号登录刷新、美区 Apple ID 凭证下发 |
| `/api/sub` | `GET`, `HEAD` | 永久链接免密，临时链接校验令牌 | 多客户端订阅下发：支持 Clash YAML、`v2rayN`（自动识别 UA 或 `?format=v2ray` 返回原生节点列表），支持永久直链（`?type=djjc\|vpn07\|bajie`）与限时/限次/可吊销的临时私人链接（`?token=...`），并在 [`key.html`](./key.html) 内置本地 SVG/PNG 订阅二维码生成 |
| `/api/sub-links` | `GET`, `POST`, `PATCH`, `DELETE` | 路由未校验访问密码 | 临时私人订阅链接生成（支持 `djjc` / `vpn07` / `bajie`）、状态查询、吊销与删除 |
| `/api/voxel` | `GET`, `POST`, `PATCH`, `DELETE` | 浏览/建造/新建世界公开。锁定/重置/删除需 `ADMIN_PASSWORD` | 方块世界公共沙盒 D1 增量方块同步（单次 ≤ 100 块、单调 `revision` + `epoch` 重置检测、自动预置 `public-oasis`） |
| `/api/game-records` | `GET`, `POST` | 公开（匿名静默刷新） | 游乐场小游戏（`2048` 最高分、`puzzle` / `memory` 最少步数）全站共享 D1 云端纪录读写 |
| `/api/sign` | `GET`, `POST`, `PATCH` | 全站浏览/书写/擦除公开。锁定/清空需 `ADMIN_PASSWORD` | 签名展板共享无限矢量画布 D1 增量同步（单次 ≤ 50 笔 `put/delete`、墓碑 `deletedIds` 同步、只读锁定与 `epoch` 清空重置） |
| `/api/horizon` | `GET`, `POST` | 公开（匿名提交与查询） | 地平线全站 D1 竞速排行榜（`?track=twilight_lake\|tidal_coast` 分赛道。`speed_trap` 测速、`drift_score` 漂移连击、`lap_time` 环道单圈前 10 榜，每（赛道，类别）自动前 50 裁剪。提交可带 `trackId`/`modelId`，无效赛道返回 400） |
| `/api/sd` | `GET`, `POST` | 访客可免密文生图/图生图、切换白名单底模、查看公开作品。连接器操作校验 Worker 身份，私密查看、工作流、画廊收录、配置/直连测速/签发连接器命令需管理员验证 | 双模式云端 GPU（`direct` 直连 ComfyUI/Forge、`agent` 安全连接器队列与中继）。对访客自动脱敏 `direct_url`/`console_url`/`hourly_rate`/`remote_models`/`tunnel_url` |
| `/api/sd-image` | `GET`, `HEAD`, `POST` | 私密图片只允许管理员访问，上传需 Worker 身份和有效的 `X-SD-Lease` | Drive 优先，D1 分块回退，读取禁止缓存 |
| `/api/*` | `*` | - | `[[catchall]].ts` 返回规范 404 JSON |

- **订阅**　[永久中继](./functions/api/sub.ts)按类型选择上游，八戒沿用同一路由。临时链接才校验有效期、次数和吊销状态。八戒面板同步要求 HTTPS 域名。旧缓存指向 IP 时，中继会尝试使用已保存的有效面板域名替换。缺失有效域名时不能假设缓存已修正。诊断时只看脱敏状态，避免记录上游 URL 或账号。
- **剪贴板**　[pan-clips.ts](./functions/api/pan-clips.ts) 复用 [pan-auth.ts](./functions/_lib/pan-auth.ts)。API Key 读写私密内容需相应读写权限及私密权限，删除检查删除权限。网页管理员入口不能代表接口的全部授权方式。

## 4. 当前进度和验证范围

| 证据 | 能确认的范围 |
| --- | --- |
| 2026-12-31，拼菜 | Chromium 390 和 1280 像素宽，10 元三人平分为 3.34、3.33、3.33 元。刷新后结清其中一人，再次刷新验证另一人仍待结。单测覆盖多份与单点混合、优惠、杂费、商家文案、月统计和备份恢复。 |
| 2026-12-30，氮气余量条 | Chromium 1440 × 900 自由漫游，按 60 Hz 驱动游戏循环，逐帧比对绘制宽度、整数百分比与车辆数据，覆盖满量、加速、耗尽后继续按住、松开与重按。模拟 844 × 390、568 × 320、390 × 844、1024 × 768 触控布局，余量条与踏板间距为 16 或 24 像素。 |
| 2026-12-30，地平线氮气 | Chromium 1440 × 900，潮汐海岸 458 自由漫游，无碰撞按住 W 和左 Shift 5 秒。按 60 Hz 驱动游戏循环，跳过 GPU 绘制。氮气状态切换从 26 次降到 2 次，镜头额外纵向振动峰峰值从约 1.8 cm 降至接近 0。松开左 Shift 改按右 Shift 可再次加速。1280 × 720 模拟 144 Hz 并抽帧绘制也只切换两次。本轮 33 个文件、185 个 Vitest 用例与构建通过。 |
| 2026-12-28，地平线 | [cea47ed](https://github.com/chn-youbai/web-cenj/commit/cea47ed) 更新港口、白崖与资源清理。随后完成桥隧和灯塔湾。五车两图通过物理模拟，浏览器检查两种模式、车库、六次切换、重试与幽灵。详见[复测范围](./docs/horizon/coast-review.md)。 |
| 2026-12-28，[00ac468](https://github.com/chn-youbai/web-cenj/commit/00ac468) | 33 个文件、180 个 Vitest 用例通过，构建有 Three.js 体积警告。两种点餐界面和五类文案在 Chromium 本地模拟账本下通过。 |
| 2026-12-28，手机和赛道 | Chromium 暗色 390×660、390×742、844×339 下测试展板落笔、撤销和重做，方块进入、跳跃、暂停和恢复。SwiftShader 低档追尾复拍发车区和白崖。 |
| 2026-12-28，协作同步 | 内存 SQLite 执行实际 SQL，覆盖双写、版本分页、清空/重置后的旧写入。客户端测试覆盖晚到轮询、后台分批、断网重试和切换世界。 |
| 2026-12-28，画室 | 直连和连接器、图片权限、Drive 故障回退、两个原生 Worker 的握手、心跳与断线均为本地模拟。Python 21 个用例通过。 |
| 2026-12-25，[406c240](https://github.com/chn-youbai/web-cenj/commit/406c240) | 账单元信息按模板渲染，添加多行编辑、预览、保存、重载和旧模板兼容测试。Chromium 使用模拟账本验证，未做真机 Safari 回归。 |
| 2026-12-25，[7bd47d8](https://github.com/chn-youbai/web-cenj/commit/7bd47d8) | 切店时保护原拼单，纸感清单和平台点餐均做过本地模拟验证。 |
| 2026-12-22，`3d58c20` 至 `89a48a6` | 八戒统一中继、临时链接、面板域名与旧缓存兼容。仅凭代码无法确认线上凭据或独立访问策略。 |
| 2026-12-28，本轮全量检查 | Biome、两套 TypeScript 校验、33 文件 183 个 Vitest 用例、Vite 构建通过。另跑 Python 21 个用例通过。Three.js 分块有体积警告。 |
| 旧版外卖静态页面 | 上次核对时两站均引用 `takeout-Kw-z7lj7.js`。仅核对外卖静态入口。 |
| 画室历史记录 | 先前在 NexGPU RTX A4000 上验证过接管 Forge 和 Quick Tunnel，引导页曾返回 200。两引擎全流程与当前心跳须按需重新验证。 |

### 仍需外部环境的验证

- **画室**　真实 GPU、Drive 与独立中转的线上联调未做。按第 5 节分开核验。连接器使用当前版本的 Pages 协议。
- **真机**　按[地平线任务书](./docs/Gemini-Carbon-Horizon.md)在实体设备复测多指操控、持续帧率与发热，另测 Safari 下的展板工具坞、方块世界横竖屏与外卖长模板编辑。
- **线上**　双站静态资源可公开核对。真实 D1 的跨端交错写入、独立 Worker 与真实 GPU / Drive 链路需要专用测试数据和相应环境，不能由模拟结果推断。


## 5. 关键运行约束

### 外卖订单和文案

- **拼菜**　v2 菜品行保留主订餐人，`sharedWith` 存其他参与人和各自结清状态。菜价乘份数后均摊，余分从主订餐人起按列表顺序分配。商家清单和菜品频次用原行，个人结算按每人一笔展开，沿用按人分杂费和按菜价比例分优惠的规则。CSV 导出个人明细，完整恢复拼菜关系用 JSON。旧版客户端保存时可能丢弃新字段，多端先刷新再编辑。

- [store.ts](./src/pages/takeout/store.ts) 的 `selectOrderShop` 只复用无菜品、费用和备注的空单。切换到其他店时允许暂时没有选中拼单。首道菜触发创建，不能回退到当天其他店铺的最后一单。继续原单请显式点选，历史混单没有自动拆分。
- [cloud-sync.ts](./src/pages/takeout/cloud-sync.ts) 同步整份账本，包含人员、店铺、订单及模板。[takeout.ts](./functions/api/takeout.ts) 以新快照覆盖旧快照。`revision` 记录版本，不能保证并发编辑自动合并。临时排查请隔离云端写入。
- [export-templates.ts](./src/pages/takeout/export-templates.ts) 定义五类文案的默认值与变量。[settlement.ts](./src/pages/takeout/settlement.ts) 负责计费、分摊和输出，[弹窗](./src/pages/takeout/export-template-modal.ts) 与实际复制复用对应生成函数。预览选择有记录的成员，缺少合适数据时使用示例。比对时确认人员和数据源相同。
- 单人催收、个人消费明细、待结总览的元信息留空时不补固定行。标题、分隔线、分组、菜品和结尾分别处理。仅完整匹配旧默认值时升级元信息，`metaVersion: 2` 使主动留空在再次载入后仍然有效。软折行不改变输出，手动回车会存入模板。
- 手机端改动需同时检查 [takeout.html](./takeout.html)、[takeout.css](./src/styles/takeout.css) 和 [账本测试](./tests/takeout-settlement.test.ts)。

### 页面、词库和存储

- [首页](./src/pages/index/main.ts)先初始化外壳，再随 920 px 断点搬移唯一的点赞按钮。手机窄栏 52 px 只属于首页。侧栏样式保持页面限定，避免覆盖子页固定控件。
- [主题](./src/core/theme.ts)与各常规 HTML 的防闪脚本共用 `cenj_theme_v1`。手动切换回系统主题时清除覆盖，保留页面恢复、可见性、焦点和跨标签同步。
- [matchSlashCommands](./src/core/nav-config.ts) 对隐藏命令去首尾空白并转小写后做完整匹配。[命令面板](./src/core/command-palette.ts) 不得将其写入最近使用、命令列表或提示。公开指令的前缀联想由另一个函数处理。
- 词典从 IndexedDB 恢复后请求云端快照，失败时读取静态词库。过词的词表缓存与个人进度独立，后者随同步码读写。[查词加载](./src/pages/vocab/idb.ts)与[过词加载](./src/pages/recite/idb.ts)的回退顺序不同。
- [网盘](./src/pages/pan/utils.ts)与[画廊](./src/pages/gallery/utils.ts)网页默认将不超过 20 MiB 的文件存 D1，超过 20 至 90 MiB 使用 GitHub Releases。超过 90 MiB 时网盘引导登记外链，画廊使用 80 MiB 分片。网盘保留旧分片下载。WebDAV 和网页共享目录数据。
- **视频排障**　[画廊](./src/pages/gallery/main.ts)当前读取 [media-file](./functions/api/media-file.ts)。对有效 Range 请求核查 206 和 Content-Range。公开与私密资源缓存策略不同。旧版客户端才按 [video.ts](./functions/api/video.ts) 排查。

### AI 画室

仅在任务涉及画室时使用本节。真实 GPU、云端发布和资源销毁均需明确目标和授权。停止连接器不会自动释放 GPU 或数据盘，计费以服务商为准。

- [任务接口](./functions/api/sd.ts)维护配置、队列、心跳和租约。直连调用 [sd-direct.ts](./functions/_lib/sd-direct.ts)，ComfyUI 异步查询，Forge 直接返回。HTTPS 页面不应嵌入 HTTP 引擎。管理员会话由 [sd-session.ts](./functions/_lib/sd-session.ts) 维护。
- [agent.py](./public/studio/agent.py) 优先接管现有引擎。签发的是连接器会话令牌，连接器会重复用于心跳和任务请求，不能分享命令或终端截图。会话哈希存在时固定密钥不作为替代。已就绪、繁忙或停止中的连接器心跳超过 95 秒失效，启动阶段单独计时，直连模式不按该规则判断。
- [原生中转](./workers/studio/index.js)为 Forge 和 ComfyUI 独立部署，使用各自的 ENGINE 与 HUB。部署配置见 [forge.jsonc](./workers/studio/forge.jsonc) 和 [comfyui.jsonc](./workers/studio/comfyui.jsonc)。调整域名需同步连接器和 Pages 白名单。引导页可达后还应核对握手、最新心跳和 `tunnel_available`。实验目录 [relay-lab](./scripts/relay-lab/README.md) 的[测试结果](./scripts/relay-lab/RESULTS.md)不能代替生产检查。
- [sd-image.ts](./functions/api/sd-image.ts) 在启用时优先写 Drive，D1 分块回退。Drive 令牌桥使用 [doPost](./scripts/gdrive_bridge.gs)，旧桥升级应保留部署 URL。模型下载按 ID、修改时间和大小区分缓存，只有返回的 206 范围符合偏移才追加，200 从头写。Quick Tunnel 失败不能说明模型下载失败。
- 默认每浏览器 5 个任务、全站 20 个，含运行中。[recoverJobs](./functions/_lib/sd-session.ts) 在请求触发时检查运行中任务。两种模式均检查总时长 900 秒。直连进度超时为 180 秒，连接器进度超时为 150 秒，连接器还检查 95 秒心跳。超时任务按已尝试次数重新排队或标记失败。
- `agent` 开启分引擎且识别到两张显卡时，使用 GPU 0 跑 Forge、GPU 1 跑 ComfyUI。站内队列和主引擎共享显卡。只有管理员能取两个授权地址，站内嵌入只允许 `https://web-cenj.pages.dev`，通过分区 Cookie 验证。独立窗口使用 Strict Cookie，认证有效期 1 小时。Python 3.12+ 环境下 Forge 自动使用 `uv` 创建 Python 3.10 隔离环境。
- `worker_native` 仅允许连接器调用。Drive 的 `native/` 保存默认输出目录图片（PNG、JPEG、WebP，每张最多 12 MiB，按内容去重）和每引擎最多 4 MiB 的 JSON 设置快照。约每 15 秒检查，正常退出前再同步。请勿把密钥写进工作流，不要共享目录。

### 游戏与画布

- 三个小游戏的网址共用 `games.html`，通过 `tab` 选择，切换时需要同步侧栏高亮和浏览器地址。拼图和翻卡复用 [航拍清单](./src/pages/gallery/photos.ts)。[纪录模块](./src/pages/games/records.ts)分别处理本地和云端最佳成绩。
- 签名展板和方块世界均使用批量写入、增量轮询与 `epoch` 重置。展板通过 `deletedIds` 同步擦除。写入只更新展示版本，读取游标只随有效拉取推进。参见 [sign/sync.ts](./src/pages/sign/sync.ts) 和 [voxel/sync.ts](./src/pages/voxel/sync.ts)。

### 地平线全屏与比赛状态

- **氮气**　[physics.ts](./src/pages/horizon/physics.ts) 在油门与氮气同时按住且余量不超过 1.5 时置位 `nitroNeedsRelease`。回充跨过阈值也不重新点火，解除任一输入后可再次触发。新车、复位和传送清除触发状态。镜头振动只由碰撞强度驱动。 [hud.ts](./src/pages/horizon/hud.ts) 直接按车辆的 `nitro` 绘制余量，用 `nitroActive` 和 `nitroNeedsRelease` 区分加速和等待松键。
- 外壳仍执行初始化，地平线与方块世界分别通过页面专用样式隐藏常驻导航，保留返回首页入口。避免全局修改 `shell.css`。手机横竖屏均须预留 HUD 与触屏操控区域。
- 由 `RaceClock` 排除倒计时和暂停时长。物理沿道路相邻线段投影，按固定步进更新，再插值渲染。只在计时赛按顺序通过全部赛段且正向冲线时记录圈速。传送进入漫游，不提交该圈。圈速与幽灵轨迹依赖同一路线，改动控制点时须考虑历史记录兼容。
- **多赛道**：赛道数据全部在 [`world-data.ts`](./src/pages/horizon/world-data.ts) 的 `HorizonTrackData`（`TWILIGHT_LAKE_TRACK` v2、`TIDAL_COAST_TRACK` v1）。`queryClosestRoad` / `queryGround` / `getRoadSampleAt` / `getDefaultSpawn` 都要传 track。`queryGround` 依赖 `track.id` 区分海岸高度场。改动任一赛道的控制点、赛段或检查点**必须递增该赛道 `version`**，幽灵与最佳成绩的本地键含版本号，旧版会被自然隔离。`race.ts` 的 `CheckpointProgress` 按赛道动态检查点顺序通过，并带防抄近道/倒车检测，不要退回固定 12 点（暮光湖 12 点，潮汐海岸 14 点）。
- **赛道与车模解耦**：`track_id`、`model_id` 相互独立。车型差异只在 [`cars.ts`](./src/pages/horizon/cars.ts) 的 `HORIZON_MODELS` 以小幅系数（±3–5%）体现，经 `resolveEffectiveCarSpec` 与调校相乘。458 为 1.0x 基线。新车 GLB 的轮子节点位于轴心，`wheelBaseRotX=0`。`ferrari.glb` 为 `-π/2`。`scene.ts` 的 `loadVehicleModel` 以最后一次请求为准。加载占位车时 `getLoadedModelId()` 返回 null，重试需要重新加载 GLB。计时赛恢复时 `setGhostModel` 使用最佳圈的 `modelId`，旧记录默认 458。同车型只共享几何，异车型按需加载。切图和退出要使迟到的回放请求失效。
- **展厅车型**：`car_concept`、`toy_car` 在展厅和地平线共用 `public/models/cars/` 原始 GLB。地平线的 `exhibit-cars.ts` 校正概念车轮轴，把 Toy Car 的轮胎和轮盖从合并网格中拆成轮组并移除展示底布。两个车型使用原涂装，换色控件只在支持独立车漆的车型显示。车型 ID 由 `shared/types.ts` 同时提供给车库 URL、回放与排行榜。
- **本地存档键**：暮光湖仍用 `cenj_horizon_best_v2` 等旧键。新赛道为 `cenj_horizon_{best|ghost|landmarks}_<trackId>_v<version>`。车库偏好含 trackId/modelId，缺失时回退 `twilight_lake` + `ferrari_458`。URL `?track=tidal_coast&model=cape_gt` 可直达。
- **海岸景物**　[coast.ts](./src/pages/horizon/coast.ts) 按路面采样生成港区、白崖、连续隧道和桥索锚点，灯塔与近岸礁石使用同一位置基准。隧道曝光按沿线路程过渡。仅改场景时保留中心线、检查点和版本。切图统一释放旧实例缓冲与去重后的纹理、几何、材质，保留两图共享的资源。
- **车库展示 CSS**：车库为桌面左抽屉 / 竖屏手机底部抽屉。[`horizon.css`](./src/styles/horizon.css) 必须保留 `.hz-garage-showcase, .hz-garage-showcase * { box-sizing: border-box }`，否则 390 px 竖屏抽屉溢出，`×` 与返回按钮被裁切。Chromium 模拟 390 × 844 已复测，展示镜头推进时也应为车头保留边距。
- **车模再生成**：`blender -b -P scripts/build_horizon_cars.py`（Blender 4.0 + `python3-numpy`）输出 `public/horizon/{cape_gt,gravel_rs}.glb`。许可与来源见 [`public/horizon/ASSETS.md`](./public/horizon/ASSETS.md)。Blender 无头无法导入 Draco 压缩的 `ferrari.glb`，校验 GLB 结构请直接解析 JSON chunk。
- **排行榜**：`/api/horizon?track=` 按赛道分榜，每（赛道，类别）裁剪前 50。无效 `trackId` 返回 400。D1 `horizon_scores` 由 `ensureHorizonTables` 幂等 `ALTER TABLE` 增加 `track_id`（默认 `twilight_lake`）与 `model_id`（默认 `ferrari_458`），不改动已有数据。

### 展板与方块世界的增量同步

- 两个接口在 D1 的同一 `batch` 内执行写入、计数和版本更新。按 `rev` 取一页时多查一条，若有截断则从下一个未读完整批次续读，响应顶层 `revision` 可能小于元数据中的最新版本。
- 新客户端写入携带 `epoch`。清空或重置后的旧写入返回 409，客户端重新加载。旧客户端省略此字段时使用请求到达时的代次，无法识别在重置前离线积压的编辑。展板全量替换时清空撤销和重做。切后台会尝试发送一批，浏览器彻底关闭时无法保证剩余批次送达。

- `voxel.html` 的 `html.voxel-page` 使用动态视口高度。`voxel.css` 需覆盖 `shell.css` 为隐藏导航设置的强制内边距，使 body、main、游戏区域都拥有完整高度。仅设置内部画布固定定位会使手机端 main 高度为 0，body 只剩顶栏预留空间。
- `main.ts` 统一切换全景、游玩和暂停。菜单和弹窗阻断角色输入，释放鼠标锁定并重置摇杆。全景只改变显示效果，不改玩家位置、游戏时间或地形。保持种子算法、方块 ID 和离线存档键兼容。
- `builder.ts` 的历史仅限本次会话当前世界。重载清空历史，收到不同的远端方块时移除该坐标的记录。重做和撤销都要走只读、碰撞、当前值检查与正常提交路径。
- `sync.ts` 继续使用 500ms 防抖、每批最多 100 块、3.5 秒轮询。写入回复中的版本不能直接推进增量读取游标，以免漏读其他玩家的提交。切换世界或发起新编辑后丢弃过期的轮询响应。

## 6. 接手和回归顺序

1. 读 [AGENTS.md](./AGENTS.md) 和本文。执行 `git status`、`git log -n 5 --oneline`，记录实际分支、提交和已有改动。保留用户未提交的内容。
2. 根据本次需求定位代码。日常阅读、单测与静态构建无需操作远端数据库、启动 GPU 或发布服务。首次检出先按第 3 节安装依赖。
3. 选择与改动有关的回归项。代码变更按仓库规则运行格式化和检查，更新交接状态。明确区分本地通过、浏览器模拟、线上静态版本和实际服务验证。

| 范围 | 最小回归 |
| --- | --- |
| 外卖 | 拼菜三人均摊，核对商家份数、每人应付与单独结清，重载后取消均摊。同日 A 店加菜、有费用后切 B 店，验证原单不变、B 店首菜开单。清空元信息再重载，核对同一人的预览与复制。另测金额变量只出现一次、手动换行与手机宽度。 |
| 双站 | 先核对页面脚本与样式版本。经授权的接口联调还需比对业务状态和数据，排除 `local_only`、未绑定 DB 和缓存差异。 |
| 画室 | 按模式分别测试探测、领单、进度、取消、出图、私密读取、Drive 及原生握手。退出时保留接管前已存在的进程。 |
| 赛车 | 直道按住 W 和 Shift 超过 5 秒，检查耗尽后不反复触发，松开后重按可加速。核对余量条和百分比随消耗、回充同步变化，手机横竖屏下不遮挡踏板。核对选车并发、失败重试、跨车型幽灵、赛道版本、旧存档和分榜。沿[五处机位](./docs/horizon/coast-review.md)复拍，切图换车至少五次，比较相同组合的资源计数。两车资产来源见 [地平线许可](./public/horizon/ASSETS.md) 与 [展厅许可](./public/models/cars/ASSETS.md)。 |
| 方块与展板 | 验证横竖屏、暂停与输入。展板不带坐标时应为 100%，带坐标时应恢复分享视角。两端从同一版本交错写入，确认下次轮询收到另一端修改。重置后重放旧代次请求应返回 409，重新拉取完整状态。 |

交付时说明核对的提交、涉及的文件、验证方法和未覆盖项。旧记录标注日期与范围，避免把一次历史验证沿用为当前服务状态。
