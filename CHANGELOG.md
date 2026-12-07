# 更新日志 / Changelog

本文档记录 **WatchParty-3D** 各个正式发布版本的更新内容与改进细节。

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
