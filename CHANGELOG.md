# 更新日志 / Changelog

本文档记录 **WatchParty-3D** 各个正式发布版本的更新内容与改进细节。

---

## [v1.2.0] - 2026-12-08

### 新增功能 / Added
- **永久 `/setup` 服务端后台管理控制台**（`setup.html`、`server/host-console.mjs`、`server/room.mjs`、`server/room-setup.mjs`）：
  - 初始化完成后，`http://127.0.0.1:41732/setup` 持续作为服务端图形管理后台（本机 `127.0.0.1`/`localhost` 无代理转发头免密直进，经公网反代或隧道远程访问需通过管理员密码签发 `HttpOnly; SameSite=Strict` 会话 Cookie 解锁）；
  - 支持官网内置频道一键切换、**自定义直播流预设库**增删改存与粘贴链接自动识别、虎牙手动备用 FLV 源、场次与门票主题编号编辑、人数上限与公网 HTTPS 域名持久化（修复修改房间密码时重置人数与域名配置的问题）、全房顶部公告、在线观众禁麦/踢出/清场、清空聊天记录及热更新房间/管理员密码。
- **WebRTC P2P 高清屏幕共享（`/setup` 与影厅设置同步支持）**（`server/screen-share.mjs`、`screen-share.js`、`broadcast.js`、`index.html`、`room-ui.css`、`settings.js`、`room-client.js`、`watch-controls.js`、`setup.html`）：
  - **默认采用 WebRTC P2P 直连**（视频流不经过 Cloudflare 代理，规避免费 CDN/Quick Tunnel 条款与 200 并发限制），并在非 Cloudflare 自建/局域网环境中保留可选服务器 HTTP 中继与自动代理侦测提醒；
  - 房主可在 `/setup`「屏幕共享」标签页一键共享整个显示器、应用窗口或浏览器标签页（支持系统/标签页声音），强制中断或接管他人共享；
  - 支持开启 **允许客户端用户发起屏幕共享** 与独立 **客户端共享权限密码**（`scrypt` 加密存储于 `data/screen-share.json`，每分钟 6 次防爆破限流）；
  - 客户端设置左侧新增独立 **「屏幕共享」** 标签页，可输入密码解锁并自定义 **总带宽上限（7.5–100 Mbps，默认 15）**、**单路码率上限（1.5–10 Mbps，默认 2.5）**、采集清晰度预设（`1080p30` / `1080p60` / `2K30`）与编码策略（`清晰优先 VP9/AV1` / `流畅优先 H.264 硬件`）；
  - 注入 `degradationPreference: 'maintain-resolution'`、SDP 高码率直起与 Opus 立体声参数、`VideoTexture` 各向异性过滤以及实时分辨率/帧率/码率/编码监控。
- **自定义虎牙房间号免登录提取**（`server/room-admin.mjs`、`server/huya-live.mjs`、`server/room.mjs`、`huya-programme.js`、`huya-source.js`）：
  - 自定义直播源新增「虎牙直播间号」，支持输入纯数字房号、字母短链房号或直接粘贴 `huya.com/<room>` 链接，由服务端匿名解析并签名原生 FLV/HLS 路线，无需用户登录态。
- **B 站服务端高清 `SESSDATA` 分发与双官流拆分**（`server/bili-advent.mjs`、`bili-advent.js`、`bili-programme.js`、`huya-source.js`、`setup.html`）：
  - 将原 B 站官流拆分为 **「B站官流 · 玩机器解说」**（官流静音 + 玩机器解说）与 **「B站官流 · 原声」**（21622811 原声不静音）；
  - 支持在 `/setup` 配置并验证服务端 B 站 `SESSDATA`（仅加密存放在服务端，绝不下发客户端），为同房观众统一分发 1080P/原画高清流，未配置时显示醒目提醒。

### 优化与修复 / Improved & Fixed
- **Cloudflare Quick Tunnel 429 容错与固定隧道 Token 模式**（`server/tunnel.mjs`、`server/launcher.mjs`）：增加 429 限流自动退避重试与中文排查引导，新增 `[3] Cloudflare 固定隧道 Token` 启动选项，并在穿透失败时提供 `[R]` 重试 / `[T]` 换固定 Token / `[2]` 切换本机开房交互菜单。
- **登录弹窗精简与可配置隐藏 IP 中继选项**（`index.html`、`room-client.js`、`room-ui.css`、`server/room.mjs`）：移除第三方社团登录入口与页脚联动信息，服务端新增「在客户端登录弹窗中隐藏 IP 隐私中继选项」持久化开关。
- **单测与 CI 覆盖扩充**（`server/screen-share.test.mjs`、`server/huya-live.test.mjs`、`server/setup-wizard.test.mjs`、`server/tunnel.test.mjs`、`server/watch-channels.test.mjs`、`server/bili-advent.test.mjs`、`.github/workflows/ci.yml`）：新增 24 组 CI 非浏览器测试（92 项用例全部通过）。

---

## [v1.1.0] - 2026-12-08

### 新增与体验升级 / Added & Improved
- **角色移动、跳跃手感与碰撞滑墙重构**（`movement.js`、`seat-navigation.js`、`game.js`）：
  - 引入 Source / CPMA / Apex 混合运动控制器，提升步行/疾跑/蹲走响应，支持急停反拉、120ms 土狼时间、140ms 落地跳缓冲、按住空格连跳、柔和低重力高弧线跳跃及自然步频（调整至原 60%）；
  - 新增斜排座椅与弧形墙体切向投影滑墙，消除贴边卡顿，并加入高刷时间步平滑、落地俯仰弹簧与地毯脚步/起跳/落地程序化音效。
- **第一人称稳像视口与真实 Semibot 机械爪手部**（`avatar.js`、`game.js`）：
  - 为第一人称手持道具（灯牌、画板、手电筒、望远镜）建立相机刚体视口层并挂载真实 Semibot 三爪手模与随色前臂，彻底消除移动、疾跑与上下台阶时的画面抖动；
  - 同步优化第一、第三人称全道具的抓握贴合度，杜绝穿模与举望远镜悬空问题。
- **手电筒照明升级**（`spectator-props.js`、`game.js`）：大幅提升聚光灯亮度、照射射程、光锥张角与体积光束范围。
- **影厅场景建筑与材质细节升级**（`lounge.js`）：
  - 银幕前斜坡统一为带实时银幕镜面反射的胡桃木实木材质并加设黄铜收边，封闭两侧台阶内侧面消除透明漏底；
  - 两侧安全门移至平直墙段并挖空墙面装饰净空，补齐后排两侧安全门前地面缺失三角形；
  - 重构后排悬挑放映室，配备透明光学玻璃三连观察窗、控制台监视屏剪影与双激光数字放映机镜头。
- **入房麦克风权限引导优化**（`index.html`、`room-ui.css`、`room-client.js`）：
  - 将「请在浏览器提示中允许使用麦克风 / 入房后按住 `V` 才会发言」提示移至上方并强化为醒目蓝框引导卡片；
  - 「只收听，继续入房」按钮刚弹出时置为灰底禁用锁定状态，右侧展示简约线条锁图标与 5 秒倒计时，倒计时结束后自动解锁。

### 修复 / Fixed
- 修复蹲姿（`Ctrl`）下按空格起跳存在约 0.3 秒延迟的问题（`game.js`）。
- 修复按方向键、疾跑、蹲走或输入法状态下按数字键 `1–9` 切换快捷栏失效的问题（`inventory.js`）。
- 修复上下台阶时角色身体与视角轻微跳动以及下台阶误触发落地顿挫的问题（`game.js`、`movement.js`）。
- 更新并补充物理、滑墙与无头浏览器移动回归测试（`server/movement.test.mjs`、`server/seat-physics.test.mjs`、`server/movement-browser.test.mjs`）。

---

## [v1.0.1] - 2026-12-08

### 新增功能 / Added
- **启动器交互开房模式选择（1 / 2）**（`server/launcher.mjs`）：启动一键绿色版时先在终端提供模式选择：
  - **`[1]` 免费公网穿透开房（推荐）**：自动生成 Cloudflare Tunnel HTTPS 临时域名，异地朋友无需公网 IP 或域名即可直接开麦联机；
  - **`[2]` 公网 IP / 自有域名开房**：支持已有公网 IP 端口映射或自有 HTTPS 反向代理。
- **按需自动下载 `cloudflared` 与实时进度条**（`server/tunnel.mjs`）：发布压缩包保持轻量不预置 `cloudflared`；首次选择模式 `[1]` 时自动按**国内镜像优先**（`gh-proxy.com` → `ghfast.top` → `ghproxy.net` → GitHub 官方源）下载到 `runtime/` 目录，实时显示百分比、已接收大小与实时速度，并校验 PE/ELF 二进制文件头，任一镜像失败自动切换下一节点。
- **国内 STUN 多节点默认配置**（`server/tunnel.mjs`、`.env.example`、`docker-compose.yml`、`install.sh`）：默认 `ROOM_ICE_SERVERS` 调整为小米、QQ、B 站公共 STUN 优先并附带 Cloudflare / Google 兜底，提升中国内地好友 WebRTC P2P 直连成功率，降低海外部署时的语音延迟。
- **单元测试补充**（`server/tunnel.test.mjs`）：新增镜像回退、伪装 HTML 拦截、进度回调、缓存复用及隧道域名解析测试。

### 优化与修复 / Improved & Fixed
- **国内穿透线路优化**：启动 `cloudflared` 时固定传入 `--protocol http2 --edge-ip-version 4`，缓解国内宽带运营商对 QUIC/UDP 限速或阻断导致的连不上问题。
- **临时域名不持久化**（`server/room-setup.mjs`）：`.trycloudflare.com` 仅用于当次向导邀请展示，不写入 `room.json`，避免下次重启更换临时域名后冲突。
- **跨平台空环境变量兼容**：修复 Docker Compose 传入空字符串 `ROOM_ADMIN_PASSWORD=""` 或 `ROOM_CAPACITY=""` 时覆盖网页向导设置的问题。

---

## [v1.0.0] - 2026-12-08

**WatchParty-3D 首个公开版本** — 面向小团体与好友圈的开源自部署网页 3D 多人电竞观赛影厅。

### 核心功能 / Highlights
- **网页端首次开房向导（`/setup`）**（`setup.html`、`server/room-setup.mjs`、`server/setup-wizard.test.mjs`）：支持图形化填写或随机生成房间号、密码、管理员口令、人数上限（1–50）、默认/自定义直播源与公网 HTTPS 地址，保存后在同一端口无缝热切换为正式影厅。
- **一键部署生态**：
  - Windows / Linux 免安装绿色一键包打包工具（`tools/build-portable.mjs`、`启动观赛影厅.bat`）；
  - Linux 云服务器一行安装脚本（`install.sh`，可选一键挂载 `caddy:2-alpine` 免费 HTTPS）；
  - `Dockerfile`、`docker-compose.yml`、`.env.example` 与 GitHub Actions 自动测试及多架构 GHCR / Release 发布流水线（`.github/workflows/ci.yml`、`.github/workflows/release.yml`）；
  - 根仓库补齐 `MIT License` 与实景截图展示（`docs/screenshots/`）。
- **房管控制台与自定义直播源**（`server/room-admin.mjs`、`settings.js`、`huya-source.js`）：
  - 支持在「设置 → 房间管理」中切换到**自定义直播源**（B 站直播间、HLS `.m3u8`、FLV `.flv` 或 HTTPS `iframe`）；
  - 新增在线**踢出成员**、**单人禁麦 / 全员禁麦**（服务端直接拦截音频帧）、**全房顶部公告**、**在线调整人数上限（1–50）**与**在线修改房间密码**。
- **类 KOOK 语音体验补齐与触屏适配**（`voice.js`、`settings.js`、`game.js`）：
  - 声音设置新增**空间音频 / 全局清晰切换**、**一键收听静音（Deafen）**、**麦克风/扬声器设备选择**与**实时麦克风电平试音条**；
  - 在触屏设备上自动显示**使用道具**与**标点**虚拟按键。
- **免重复登录与账号授权体验**（`room-client.js`、`server/room-admin.mjs`）：
  - 同浏览器同房间免弹窗直连，设置内提供**「取消免密登录」**按钮（下次弹出 GitHub 暗色风格登录框并预填用户名与密码掩码）；
  - 管理员密码校验后签发绑定当前设备与账号的持久化授权，无需反复输入，支持手动「取消本机免密」。
- **156 席暗光红丝绒 3D 影厅、标点、留言板弹幕与道具系统**：
  - 浅弧巨幕、三区动态银幕溢光、地板反射、放映机光束、空气灰尘粒子与 WebGL2 MSAA + Bloom；
  - 鼠标中键同屏实时标点（普通/放大观赛双模式可用）、`Enter` 留言板与头像昵称同屏弹幕；
  - 全 3D 模型缩略图道具栏、高精建模手电筒（`SpotLight` + 体积光锥）、第一人称望远镜、12 支 CS2 Major 战队可穿戴队服、应援灯牌/画板及战队专属电子门票。
