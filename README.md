# watchparty-3d

> 沉浸式网页 3D 多人电竞观赛影厅，支持持票选座、空间语音、弹幕与手电筒/灯牌/望远镜等互动道具。
>
> A zero-build browser-based 3D multiplayer esports cinema with ticketed seating, spatial voice chat, live streams, and interactive props.

---

## 简介 / Overview

基于原生 **Three.js + JavaScript + Node.js (`ws`)** 构建的零打包网页 3D 多人观赛影厅。和朋友持票入座、开启空间语音一起看电竞直播，还能在暗光巨幕厅里举应援灯牌、打手电筒或用望远镜放大看比赛。

Built with vanilla **Three.js, JavaScript, and Node.js (`ws`)** with no frontend build step. Grab a ticket, take a seat with friends in a dark velvet auditorium, watch live esports streams together with spatial WebRTC/Web Audio voice chat, and interact using cheer lightboards, flashlights, and binoculars.

## 核心特性 / Features

- **156 席暗光红丝绒巨幕影厅 / 156-Seat Velvet Auditorium**：浅弧 16:9 巨幕、三区动态银幕溢光、舞台地板实时银幕反射着色器、放映机体积光束、空气灰尘粒子与零依赖 WebGL2 MSAA + Bloom 后处理。
- **持票选座与多人同步 / Ticketed Seating & Multiplayer Sync**：房内随机出票与抢座裁定、座位图（`B`）、角色移动/跳跃/蹲姿/欢呼/口型动作及穿戴装备全房同步。
- **空间语音与降噪 / Spatial Voice & Noise Suppression**：WebRTC 点对点 + 房间中继双路径、基于距离/方向/遮挡的 Web Audio 空间化、集成 RNNoise 降噪与自由麦/按键说话切换。
- **实时直播与房间互动 / Live Streams & Room Chat**：支持多直播频道与管理员切台、放大观赛模式（`G`）、房间弹幕与 30 秒自动显隐聊天栏（`Enter`）、场景表面标点。
- **趣味观赛道具 / Interactive Spectator Props**：
  - **应援灯牌 & 自定义画板**：举牌时本地动态点光源实时照亮本人与邻座；
  - **手电筒（左键开关）**：真实 `SpotLight` + 体积光锥，全房可见光束与照亮区域；
  - **望远镜（按住左键）**：平滑变焦至 `FOV 21°` 并带双手举镜同步动作；
  - **饰品装备**：礼帽、鸭舌帽、墨镜及战队专属纸质门票。

## 快捷按键 / Controls

| 按键 / Key | 功能 / Action |
|---|---|
| `W A S D` / 方向键 | 移动 / Move |
| `Space` / `Ctrl` | 跳跃 / 蹲下 / Jump & Crouch |
| `F` | 坐下 / 离座 / Sit or Stand |
| `G` | 放大观赛 / 返回影厅 / Focus Screen |
| `Tab` | 打开物品栏与背包 / Inventory |
| `Enter` | 打开房间聊天 / Room Chat |
| `B` | 打开影厅座位图 / Seat Map |
| `V` / `H` | 切换视角 / 欢呼 / Camera & Cheer |
| 鼠标左键 / `LMB` | 使用手持道具（手电筒开关、望远镜变焦、举牌/看票） |

## 快速启动 / Quick Start

环境要求：**Node.js >= 22**。

```bash
# 安装服务端依赖（零构建步骤）
npm ci --prefix server --omit=dev --ignore-scripts

# 启动本地房间服务（Windows PowerShell）
powershell -File server/start-room.ps1

# 或直接运行
node server/room.mjs
```

更多服务端环境变量、房间管理与反代部署说明见 [server/README.md](server/README.md)。

## 测试 / Tests

```bash
node --test server/huya-live.test.mjs server/room.test.mjs server/room-admin.test.mjs server/voice-spatial.test.mjs server/huya-danmu.test.mjs server/seat-sight.test.mjs server/seat-physics.test.mjs
```

## 素材与第三方许可 / Credits & Licenses

第三方库、模型纹理、队徽素材及弹幕/降噪模块许可均保留在各自目录的说明与许可文件中：
- `assets/cinema/README.md`、`assets/gear/README.md`、`assets/tickets/README.md`
- `vendor/`
- `server/HUYA-DANMU-LICENSE.txt`、`server/BILI-DANMU-LICENSE.txt`
