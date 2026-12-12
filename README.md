# WatchParty-3D

[![CI](https://github.com/SonicZhan/WatchParty-3D/actions/workflows/ci.yml/badge.svg)](https://github.com/SonicZhan/WatchParty-3D/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/SonicZhan/WatchParty-3D)](https://github.com/SonicZhan/WatchParty-3D/releases)
[![Changelog](https://img.shields.io/badge/Changelog-查看更新日志-blue)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-Zero--Build-black?logo=threedotjs)
![Docker](https://img.shields.io/badge/Docker-Compose_Ready-2496ED?logo=docker&logoColor=white)

> 面向小团体与好友圈的开源自部署网页 3D 私人电竞观赛影厅——支持中键同屏标点、类 KOOK 实时语音沟通、房间留言板与同屏弹幕，以及持票选座与互动观赛道具。
>
> An open-source, self-hostable 3D multiplayer esports watch-party cinema in the browser, built for small friend groups—featuring middle-click screen pinging, real-time voice chat, room message board & live screen danmaku, ticketed seating, and interactive props.

---

## 项目灵感与设计理念 / Inspiration & Philosophy

本项目受到 [**palpitei.win/arena**](https://palpitei.win/arena) 的启发而制作，但在产品定位与实现理念上有所不同：

- 我们非常认可基于 **Web + Three.js** 的轻量化 3D 多人在线观赛形态——无需下载客户端，即可在浏览器中营造出极具临场感与集体氛围的观赛体验。
- 在此基础上，**WatchParty-3D** 更加聚焦于**开源、可自由部署与二次定制的私人观赛场景**：面向通常由数人至数十人组成的**小团体、社团或好友圈**，通过私有密码房间、内置实时语音沟通、同屏标点与互动道具，打造更贴近“和朋友坐在一起看比赛聊天”的沉浸式私密观赛空间。

> Inspired by [**palpitei.win/arena**](https://palpitei.win/arena), **WatchParty-3D** shares the vision of lightweight, high-atmosphere 3D watch parties powered by Web + Three.js, while taking a different path: an **open-source, self-hostable, and customizable** private cinema tailored for small-to-medium groups (typically a few to a few dozen friends), centered around real-time voice communication and close-knit social interaction.

### 定位与差异化 / Positioning & Comparison

| 方案类型 / Category | 安装门槛 | 开源自部署 | 3D 影厅氛围 | 内置开黑语音 | 特色观赛互动 |
|---|---|---|---|---|---|
| 传统 2D 一起看（Watch2Gether 等） | 浏览器直开 | 部分开源 | 无 | 多需外接语音 | 进度同步 + 侧边聊天 |
| 重度客户端 / VR 影院（Bigscreen / VRChat） | 需下载客户端 / VR | 闭源 | 极强 | 支持 | 空间社交 |
| 闭源公共 3D 观赛大厅（Palpitei Arena） | 浏览器直开 | 闭源托管 | 万人体育场 | 无 | 阵营分座 + 赛事竞猜 |
| **WatchParty-3D（本项目）** | **浏览器直开** | **MIT 开源 · Docker 一键部署** | **156 席暗光红丝绒巨幕厅** | **自由麦/PTT + RNNoise 降噪 + 空间/全局切换** | **中键同屏标点 + 留言板弹幕 + 手电/望远镜/战队队服** |

## 简介 / Overview

基于原生 **Three.js + JavaScript + Node.js (`ws`)** 构建，**前端零构建/零打包步骤**，开箱即可自部署。与朋友进入同一密码房间、持票入座，在暗光巨幕厅内开启实时语音并同步观看电竞直播，随时用中键在屏幕上标出战术重点、发房间弹幕互动，或举起应援灯牌、手电筒与望远镜一起助威。

Built with vanilla **Three.js, JavaScript, and Node.js (`ws`)** with **zero frontend build step**. Self-host a private room, take seats together in a dark velvet auditorium, talk over built-in WebRTC/Web Audio voice chat, ping key moments directly on the live screen, send room danmaku, and cheer with interactive 3D props.

## 实景预览 / Screenshots

| 暗光巨幕与应援灯牌 / Velvet Auditorium & Lightboard | 手电筒与座椅细节 / Flashlight & Seating |
|---|---|
| ![暗光巨幕与应援灯牌](docs/screenshots/cinema-lightboard.png) | ![手电筒与座椅细节](docs/screenshots/cinema-flashlight.png) |

| 物品栏与战队队服 / Inventory & Major Jerseys | GitHub 暗色登录弹窗 / Auth Dialog |
|---|---|
| ![物品栏与战队队服](docs/screenshots/cinema-inventory-jersey.png) | ![登录弹窗](docs/screenshots/cinema-login.png) |

## 特色功能 / Core Features

### 重点互动体验 / Highlighted Social Features

- **中键同屏标点（实时重点提示） / Middle-Click Screen & Surface Pinging**
  - 在影厅视角或**放大观赛模式（`G`）**下，直接按下**鼠标中键**（支持在设置中自定义按键），即可在直播银幕或影厅任意表面投射全房实时同步的定位标记，方便在残局、团战、战术走位或精彩操作时快速与朋友指出画面重点。
- **内置实时语音沟通（类 KOOK 语音频道体验） / Built-In Voice Chat (KOOK-Style Experience)**
  - 无需额外开启第三方语音软件，进房即可开麦畅聊；提供**自由麦 / 按键说话（PTT）**一键切换、**RNNoise 神经网络实时降噪**、**按成员独立调节音量（0%–200%）**、**空间音频 / 全局清晰（类 KOOK）开关**、**一键收听静音（Deafen）**、**输入/输出音频设备切换**及设置内**实时麦克风电平试音条**，并结合 WebRTC 点对点与服务端中继双路径保障连通性，还原类似 KOOK 等语音开黑工具的流畅交流体验。
- **房间留言板与同屏弹幕 / Room Message Board & Live Screen Danmaku**
  - 按 `Enter` 键呼出房间留言板，输入内容并回车即可发送全房成员可见的聊天消息（保留房内近期记录，收到新消息时聊天栏会自动半透明浮现 30 秒且不抢占操控焦点）；与此同时，该消息会以**带发言者头像与昵称的专属弹幕**形式直接划过直播画面，与直播平台原生弹幕清晰区分。

### 影厅氛围与扩展能力 / Cinema & Immersion

- **156 席暗光红丝绒巨幕影厅 / 156-Seat Velvet Auditorium**：浅弧 16:9 巨幕、三区动态银幕溢光、舞台地板实时银幕反射着色器、放映机体积光束、空气灰尘粒子与零依赖 WebGL2 MSAA + Bloom 后处理。
- **持票选座与多人同步 / Ticketed Seating & Multiplayer Sync**：房内随机出票与抢座裁定、角色移动/跳跃/蹲姿/欢呼/口型动作及穿戴装备全房同步。
- **多路直播与独立房管 / Live Streams & Room Admin Controls**：内置多直播频道并支持**自定义直播源**（B 站直播间、虎牙直播间、HLS `.m3u8`、FLV 或 HTTPS `iframe` 嵌入），房主可通过密码解锁后台，在线**切台、踢出/全房禁麦成员、发布顶部公告、调整房间人数上限（1–50 人，需注意多人语音带宽）与修改房间密码**，同时支持放大观赛模式（`G`）。所有代码开源透明，支持按需私有化部署与二次开发。
- **手机 / 触屏端适配与持续集成 / Touch Controls & CI**：在触屏设备上自动显示**使用道具**与**标点**虚拟按键，与桌面端键鼠操控保持一致。GitHub Actions 会对主分支推送和拉取请求执行语法检查及核心单元与服务端回归测试。
- **趣味观赛道具 / Interactive Spectator Props**：
  - **应援灯牌 & 自定义画板**：举牌时本地动态点光源实时照亮本人与邻座；
  - **手电筒（左键开关）**：真实 `SpotLight` + 体积光锥，全房可见光束与照亮区域；
  - **望远镜（第一人称按住左键）**：平滑变焦至 `FOV 21°` 并带双手举镜同步动作；
  - **饰品装备与战队队服**：高精建模礼帽、金框墨镜、可穿戴 **12 支 CS2 Major 战队队服**（含可动短袖，随设置中的支持战队实时同步切换）及战队专属纸质门票；所有道具与装备栏均实时生成 3D 模型缩略图。

## 快捷按键 / Controls

| 按键 / Key | 功能 / Action |
|---|---|
| `W A S D` / 方向键 | 移动 / Move |
| `Space` / `Ctrl` | 跳跃 / 蹲下 / Jump & Crouch |
| `F` | 坐下 / 离座 / Sit or Stand |
| `G` | 放大观赛 / 返回影厅 / Focus Screen |
| `鼠标中键 / MMB` | 银幕与场景表面实时标点（支持放大模式） / Ping Screen & Surface |
| `Enter` | 打开房间留言板（发送消息并同步划过直播弹幕） / Room Chat & Danmaku |
| `Tab` | 打开物品栏与背包 / Inventory |
| `V` / `H` | 切换视角 / 欢呼 / Camera & Cheer |
| `鼠标左键 / LMB` | 使用手持道具（手电筒开关、第一人称望远镜变焦、举牌/看票） |

## 快速启动 / Quick Start

### 方式一：Windows 绿色一键免安装版（最简单 / Portable Bundle）

无需安装 Node.js 或 Docker，开箱即用：
1. 前往本仓库右侧 [**Releases**](https://github.com/SonicZhan/WatchParty-3D/releases) 页面下载最新的 **`WatchParty-3D-*-win-x64.zip`**（压缩包轻量不含穿透工具；Linux 用户可下载 `linux-x64.tar.gz`）。
2. 解压后双击 **`启动观赛影厅.bat`**，在终端选择开房模式：
   - **输入 `1`（推荐 · 免费公网一键开房）**：首次运行会自动从国内镜像加速下载 `cloudflared` 到 `runtime/` 目录（实时显示进度条），并以 `HTTP/2 + IPv4` 国内优化线路自动开启 HTTPS 临时穿透域名——**无需域名、无需公网 IP，异地朋友直接打开链接即可开麦观赛**；
   - **输入 `2`（公网 IP / 自有域名）**：适合已配置路由器端口转发或 HTTPS 反代的用户（注：浏览器在纯 HTTP 公网 IP 下无法开启麦克风）。
   - **输入 `3`（Cloudflare 固定隧道 Token）**：Zero Trust 免费账户即可创建，域名固定且不受临时隧道 429 限流影响。
3. 首次启动自动打开带一次性安全令牌的网页向导 **`/setup?token=...`**，填写房间号、密码与管理员口令即可开房；初始化完成后通过启动日志或 `data/host-token` 链接进入 **`/setup`** 服务端管理后台。内置国内高可用多节点 STUN（小米/QQ/B站/Cloudflare），海外部署时国内好友语音也能高概率 P2P 直连。B 站服务端 `SESSDATA` 在落盘时使用由房间密钥派生的密钥进行 AES-256-GCM 加密保存（权限 `0600`），绝不下发至浏览器。

### 方式二：Linux 服务器一行命令部署（支持自动 HTTPS / One-Line Installer）

适合云服务器、VPS 或社团服务器部署，自动拉取 GHCR 预构建镜像、开启 `/setup` 网页向导，并可选自动挂载 **Caddy 免费 HTTPS 证书**：

```bash
curl -fsSL https://raw.githubusercontent.com/SonicZhan/WatchParty-3D/main/install.sh | bash
```

### 方式三：Docker Compose / 手动运行源码

```bash
# Docker Compose（默认启用 /setup 网页向导，也可提前复制 .env.example 为 .env）
docker compose up -d

# 需要对齐解说时，从当前源码构建主服务和可选工作进程
docker compose --profile commentary up -d --build
```

或使用 **Node.js >= 22** 直接源码运行（零构建步骤）：

```bash
# 安装服务端依赖
npm ci --prefix server --omit=dev --ignore-scripts

# 启用网页向导并启动（推荐）
ROOM_SETUP_MODE=1 node server/room.mjs

# 或 Windows PowerShell 一键启动
powershell -File server/start-room.ps1

# 也可使用零依赖命令行工具无界面开房或供脚本/Agent 操作（详见 server/README.md）
node server/cli.mjs help
```

更多服务端环境变量、房间管理、CLI/Agent 操作与反代部署说明见 [server/README.md](server/README.md#命令行与-agent-操作serverclimjs)。

## 测试 / Tests

```bash
npm test --prefix server
npm run test:ingress --prefix server
npm run test:browser --prefix server
```

CI 与发布流程共用 [server/package.json](server/package.json) 的 `test` 清单。CI 还会运行本地 TLS 入口测试并检查可选解说镜像。入口测试需要 Python 与 OpenSSL，浏览器回归需要 Edge 或 Chromium、Playwright 和 FFmpeg。详见[测试依赖](server/README.md#测试)和[本机多人负载基准](server/README.md#本机多人负载基准)。

---

## 开源技术与素材来源 / Open-Source Credits & Licenses

本项目使用了以下开源库、工具与开放许可素材，对应完整许可证文本均保留在仓库相应目录中：

| 模块 / Module | 来源与作者 / Source & Author | 协议 / License | 仓库内许可文件 / License File |
|---|---|---|---|
| **3D 渲染引擎** | [Three.js](https://threejs.org/) (`three.min.js`) | MIT | `vendor/three.LICENSE` |
| **HLS 直播播放** | [hls.js](https://github.com/video-dev/hls.js) (`hls-1.6.13.min.js`) | Apache-2.0 | `vendor/HLS-LICENSE.txt` |
| **FLV 直播播放** | [flv.js](https://github.com/bilibili/flv.js) (`flv-1.6.2.min.js`) | Apache-2.0 | `vendor/FLV-LICENSE.txt` |
| **UI 动效库** | [Anime.js](https://animejs.com/) (`anime-waapi-4.5.0.js`, Julian Garnier) | MIT | `vendor/ANIMEJS-LICENSE.md` |
| **WebSocket 服务端** | [ws](https://github.com/websockets/ws) (`server/package.json`) | MIT | npm dependency |
| **语音降噪核心** | [RNNoise](https://gitlab.xiph.org/xiph/rnnoise) (Mozilla / Jean-Marc Valin / Xiph.Org) | BSD-3-Clause | `vendor/noise/RNNOISE-LICENSE.txt` |
| **RNNoise WASM 构建** | [@shiguredo/rnnoise-wasm](https://github.com/shiguredo/rnnoise-wasm) (`rnnoise.wasm`) | Apache-2.0 | `vendor/noise/SHIGUREDO-LICENSE.txt` |
| **降噪 AudioWorklet 封装** | `workletProcessor.js` (翠 / green) | MIT | `vendor/noise/LICENSE` |
| **虎牙直播弹幕协议适配** | 改编自 [junlive](https://github.com/junjunni) (峻峻尼 / junjunni) | MIT | `server/HUYA-DANMU-LICENSE.txt` |
| **B 站直播弹幕与打包依赖** | `bilibili-live-danmaku`、`@floating-live/cookies`、`protobufjs`、`pako`、`long`、`md5` 等 | MIT / BSD-3-Clause / Apache-2.0 / Zlib | `server/BILI-DANMU-LICENSE.txt` |
| **UI 按钮与滑块控件** | [Uiverse](https://uiverse.io/) (`Voxybuns/lucky-fireant-71`、`satisshTechie/sharp-hound-14`) | MIT | `vendor/uiverse/LICENSE`, `vendor/uiverse/README.md` |
| **手电筒体积光锥着色器思路** | 参考 `threex.volumetricspotlight` / John Chapman Volumetric Spotlight | MIT | `spectator-props.js` |
| **双路解说帧对齐功能灵感** | 参考 [Fy1ng/Fy1Sync](https://github.com/Fy1ng/Fy1Sync)（官方画面+主播解说自动对齐延迟思路；本项目以 Node.js + Canvas 独立实现，未复用其源码） | GPL-3.0-or-later（仅思路参考） | `server/commentary-align.mjs`, `bili-commentary.js` |
| **解说服务媒体命令行工具** | [FFmpeg](https://ffmpeg.org/) & [Streamlink](https://streamlink.github.io/)（独立解说容器调用） | LGPL/GPL / BSD-2-Clause | `server/Commentary.Dockerfile` |
| **影厅 PBR 织物与木纹贴图** | [ambientCG](https://ambientcg.com/) (`Fabric 026`、`Fabric 028`、`Wood 028`, Lennart Demes) | CC0 1.0 | `assets/cinema/README.md` |
| **角色饰品 3D 模型** | [Poly Pizza](https://poly.pizza/) (`Top hat` by Poly by Google; `Glasses` by iPoly3D) | CC BY 3.0 / CC0 1.0 | `assets/gear/README.md` |

---

## 第三方素材声明与免责说明 / Third-Party Assets & Copyright Notice

> **重要声明：以下非开源素材均未获得版权方或商标权利人官方授权，仅用于个人非商业学习与技术演示。**
>
> **Important Notice: The third-party game assets and team marks listed below are NOT officially licensed or authorized by their respective rights holders and are included solely for personal, non-commercial study and demonstration.**

1. **角色 3D 模型与贴图（`assets/cinema/semibot.bin`、`assets/cinema/semibot-*.png`）**
   - 来源于 **semiwork** 开发的商业游戏 **R.E.P.O.**（详见 `assets/cinema/README.md`）。该部分资产**不属于**上述 CC0 或开源许可范围，版权完全归 **semiwork** 所有。
   - **下架承诺**：如版权方（semiwork）或相关权利人对本项目使用该模型存在任何异议或提出下架要求，作者将在收到通知后**立即删除相关资产并替换为原创模型**。
   - *The Semibot character mesh and textures originate from the game **R.E.P.O.** by **semiwork** and remain the exclusive property of semiwork (outside any CC0/OSS license). If semiwork or any rights holder objects or requests removal, these assets will be immediately taken down and replaced with original models.*
2. **电竞战队队徽与赛事贴纸（`assets/tickets/*.png`）**
   - 所有战队徽标与纪念贴纸的商标及著作权归各自电竞俱乐部与权利人（含 Valve 等）所有（来源清单见 `assets/tickets/README.md`），本项目未声称获得任何授权。如权利人要求移除，将第一时间删除。
3. **直播源与弹幕接口适配（`server/huya-*`、`server/bili-*`、`server/douyu-*`、`server/pgl-*`）**
   - 仅用于个人技术研究与学习交流，与虎牙、Bilibili、斗鱼、YouTube/PGL 等平台无任何官方合作、隶属或背书关系。请遵守各平台服务条款与当地法律法规。

---

## 更新日志与开源协议 / Changelog & License

- 版本更新记录见 [CHANGELOG.md](CHANGELOG.md)（每次发版均会同步附带当次更新详情到 GitHub Releases）。
- **MIT 协议仅覆盖 WatchParty-3D 原创代码**：[MIT License](LICENSE) 仅适用于本项目原创编写的代码；第三方开源依赖遵循其各自协议（见 `vendor/` 与 `server/*LICENSE*`），而仓库中用于技术演示的商业游戏 3D 模型（`assets/cinema/semibot.bin` 等）及电竞战队商标/队徽（`assets/tickets/`、`assets/jerseys/`）**不属于 MIT 或 CC0 授权范围**，版权归各自权利人所有（详见上文「第三方素材声明与免责说明」）。
