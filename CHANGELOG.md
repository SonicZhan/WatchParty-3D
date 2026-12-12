# 更新日志 / Changelog

本文档记录 **WatchParty-3D** 各个正式发布版本的更新内容与改进细节。

---

## [Unreleased]

### 优化 / Improved
- 中继上传长时间停滞时自动释放对应的共享名额，避免后续观众一直看到黑屏。接收端在请求超时后会从可播放的关键帧恢复。
- 举牌、收牌、切换道具和查看门票时，可在上一条姿态发出 40 毫秒后提前同步。持续移动仍沿用原发送频率。
- 多人同时移动时，支持批量同步的新客户端把邻近的姿态变化合并接收。保留坐标、朝向与道具精度，旧客户端仍逐条接收。座位、聊天和成员进出按原先顺序生效。
- B 站原生播放器首次播放时请求一次原画。房间内缺少直连地址时更快尝试重新获取，保留原生画面作为回退。
- 独立解说容器包含可直接启动的服务代码。对齐服务按每秒 4 帧采集参考画面，共用异步读取的音频分段索引。浏览器在有效画面达到 6 秒后开始匹配，切源、暂停、跳转或匹配失效时及时静音并重新校验。
- 解说匹配为 50 人同时入场预留首次请求额度。触发限流后错开重试，使用历史画面对齐前确认它与当前画面处于连续时间线。
- HTTP 屏幕共享按中继的持续上行额度选择录制码率。限流或短暂断网时会按原序号重试，持续积压会降低录制码率并重新缓冲，超过保护上限才停止并释放共享。修复未勾选系统声音时纯视频中继失败，以及中途加入时从非关键帧开始播放的问题。WebRTC 直连保留原有设置。
- 入场发票与房主面板异步读取场次配置，同一版本只解析一次。入场等待期间如果已退出登录或房间已满，将按最新状态处理。
- 满员观赛时，虎牙与 B 站弹幕连接按房间容量预留重连名额。入口服务为并发加载、语音与弹幕连接预留空间。
- **多人兜底语音**：新客户端与新服务端配合时，发言者每 40 ms 只上传一份 PCM，由房间服务依照实时订阅列表分发，避免多人订阅时因重复上传触发断线。保留旧版逐人发送、房管禁麦、单个听众限流和积压丢帧。
- **多人同步与进房加载**：普通房间广播共用一次编码结果，批量姿态按成员排除自己的更新。无声时跳过重复姿态，忽略转身、视线和急停动画收尾时小于 `10⁻⁹` 的浮点变化，位置、道具和发言仍按原有精度转发。多人首次请求同一静态文件时共用一次压缩，浏览器复访时可通过 ETag 校验复用本地资源。
- **本地容器构建**：主服务构建时排除便携包产物和独立宣传视频工程，减少构建上下文和镜像中的无关文件。
- **重写 3D 垂直同步限帧器并新增实际帧率显示**（`game.js`、`index.html`、`settings.js`、`server/watch-channels.test.mjs`）：
  - 垂直同步开启时通过 `requestAnimationFrame` 时间间隔中位数测算显示器刷新周期，使用刷新率的整数分之一（允许最高超出上限 18%）作为整除出帧步长，消除高刷屏上的漂移丢帧与不均匀跳帧；
  - 设置页「图像」新增实际刷新率与 3D 帧率状态提示，并将「不限帧」文案调整为「不限帧 · 跟随刷新率」；
  - 本地设置升至 `v6`，自动将旧版默认 `144` 帧上限迁移为 `0`（跟随刷新率）。
- **HLS 直播转封装移出主线程**（`server/room.mjs`、`huya-programme.js`、`bili-programme.js`、`bili-advent.js`）：
  - 为 `huya-source.html` 的 `Content-Security-Policy` 响应头追加 `worker-src 'self' blob:`，并在各处 `Hls` 实例启用 `enableWorker: true`；
  - `flv.js 1.6.2` 启用 Worker 时内置脚本会在独立线程抛出 `Class extends value undefined` 异常，故 FLV 转封装暂保留在主线程执行。
- **消除每帧强制样式/布局重算**（`broadcast.js`）：
  - 通过 `ResizeObserver`、`resize` 与 `fullscreenchange` 缓存画布尺寸，不再在每帧渲染循环中直接读取 `canvas.clientWidth`/`canvas.clientHeight`。

### 修复 / Fixed
- 更换或清除 B 站凭据时，同时失效尚未完成的直播解析，防止旧结果重新进入缓存。

---

## [v1.2.4] - 2026-12-10

### 新增 / Added
- **设置页新增「关于」分类与 GitHub 项目入口**（`index.html`、`room-ui.css`）：
  - 在设置弹窗左侧分类栏新增「关于」标签页，展示项目简介与 GitHub 开源仓库直达链接（`https://github.com/SonicZhan/WatchParty-3D`），并微调桌面端侧栏间距以容纳六项分类。
- **全屏紧凑按键提示与语音/进场提示音**（`index.html`、`room.css`、`room-ui.css`、`settings.js`、`voice.js`、`room-client.js`、`server/room.mjs`）：
  - 在全屏观赛（含鼠标锁定模式）下保持右下角按键提示可见，收紧排版间距并新增 `F2 设置` 提示按钮（支持点击打开设置）；
  - 新增仅自己可见的开关麦提示音（兼容自由麦开/闭麦与按住说话起/停麦）及入房/新观众进场提示音，内置原创 Web Audio 合成提示音并支持挂载自定义 `assets/audio/kook-*.mp3` 音频文件覆盖。
- **设置页新增独立音效音量调节**（`index.html`、`room-ui.css`、`settings.js`、`voice.js`、`room-client.js`、`game.js`）：
  - 在「设置 → 声音」新增「音效音量」滑条（默认 `10%`），统一控制语音开关麦/进场提示音、标点提示音以及角色脚步/起跳/落地音效。

### 优化与修复 / Fixed & Improved
- **调整默认直播音量为 10%**（`settings.js`、`index.html`、`watch-controls.js`、`huya-source.js`、`watch-sync.js`）：
  - 将默认比赛/直播音量下调至 `10%`，同步更新设置页默认滑条与各播放器/屏幕共享兜底音量；
  - 将本地设置版本升级至 `v5`，自动将旧版未修改的默认直播音量（`65%` / `15%`）迁移至 `10%`，同时保留用户此前手动调整过的自定义音量。

---

## [v1.2.3] - 2026-12-09

### 新增 / Added
- **服务端命令行工具与 Agent 无界面操作支持**（`server/cli.mjs`、`server/host-console.mjs`、`server/room.mjs`、`server/package.json`、`server/cli.test.mjs`）：
  - `/api/host/*` 管理接口新增 `Authorization: Bearer <host-token>` 鉴权支持，免去浏览器 Cookie 与 `Origin` 头依赖（同时与后台解锁共用 6 次/分钟 IP 限流）；
  - 新增零依赖 CLI `server/cli.mjs`（含 `guansai` bin 与 `npm run cli --prefix server`），支持状态/成员/切台/直播源预设/场次/容量/公告/改密/B 站凭据/虎牙备用源/清聊天/停共享/锁定与通用 `api` 兜底命令；
  - 支持 `--json` 结构化输出、`--yes` 高危操作确认与稳定退出码（`0`–`6`），并提供 `commands --json` 机器可读命令目录供 Agent 发现；
  - 新增离线无界面初始化命令 `init`（支持 `--password-stdin` 安全写入 `room.json` 与 `admin-password`）、`login` 与 `token [--link]`，并补齐服务端集成与离线回归测试 `server/cli.test.mjs`。

---

## [v1.2.2] - 2026-12-08

### 安全加固 / Security
- **修复 `/setup` 后台与首次开房向导鉴权绕过风险**（`server/host-console.mjs`、`server/room-setup.mjs`、`server/room.mjs`、`server/launcher.mjs`、`setup.html`）：
  - 移除基于请求 `Host: 127.0.0.1` 与转发头的后台免密旁路；改为启动时生成一次性 `host-token`（落盘至 `data/host-token`，权限 `0600`）并通过 `/setup?token=...` 换发全站作用域 `HttpOnly; SameSite=Strict` 会话 Cookie；
  - 首次开房向导新增 `setup-token` 校验（落盘至 `data/setup-token`，初始化完成后自动删除）、提交互斥锁、`Origin`/`Host` 校验及 `headersTimeout`/`requestTimeout` 超时限制；
  - `/ws-host-screen` 升级与消息收发新增 `authEpoch` 与会话过期联动，锁定或轮换管理员密码时即时踢断旧远程屏幕共享连接。
- **修复自定义 `iframe` / 流媒体 URL XSS 与 CSP 缺失**（`huya-source.js`、`server/room-admin.mjs`、`server/room.mjs`）：
  - 严格限定自定义直播源仅允许 `https:` 或本机回环 `http://127.0.0.1` / `http://localhost`，拒绝 `javascript:`、`data:` 及含 `user:pass@` 凭据的 URL；
  - 为自定义 `iframe` 添加 `sandbox` 属性限制，并在服务端响应 `huya-source.html` 时下发 `Content-Security-Policy` 响应头。
- **强化 `cloudflared` 自动下载完整性与传输安全**（`server/tunnel.mjs`）：
  - 固定 `cloudflared` 版本（`2026.12.0`）并内置官方全平台 SHA-256 校验和，流式下载与本地缓存复用时强制校验哈希；
  - 重定向仅允许 HTTPS（禁止协议降级），临时文件采用 `randomUUID()` 并原子 `rename` 覆盖，同时改为基于累积日志窗口匹配隧道 URL 与连接就绪标识。
- **强化服务端限流、会话治理、AES-256-GCM 加密与多标签页管控**（`server/room.mjs`、`server/room-admin.mjs`、`server/screen-share.mjs`、`server/bili-advent.mjs`、`server/huya-danmu.mjs`）：
  - 修复登录限流、后台解锁限流与客户端共享密码限流（共享密码最短提升至 8 位，在 `scrypt` 之前计次并限制并发验证数，仅清理过期限流条目）；
  - 踢出与禁麦操作按账号 `group` 同步覆盖同账号全部标签页，并即时关闭被踢/登出/过期用户的弹幕 SSE 连接且清理心跳定时器；
  - `screen-signal` 按角色限制 `offer`/`answer` 方向并在超出配额时断开连接（`1008`）；
  - 为 `/api/commentary/match` 增加 12 KB 请求体上限与用户限流，为 `/api/bili-stream` / `/api/bili-advent` 增加 12 秒缓存、并发请求合并与限流，并使用 AES-256-GCM 加密落盘保存 B 站 `SESSDATA`；
  - 串行化 `room.json`、`show.json`、`streams.json`、`huya-live-url`、`admin-password` 与 `session.json` 写入，且 `/api/admin/capacity` 改为持久化保存；
  - 完善 `Secure` Cookie 判定（兼容可信 HTTPS 代理），并在登录重连时清理旧会话 Token、限制单组会话上限与清理过期记录。

### 修复与优化 / Fixed & Improved
- **修复手持门票左键查看动作异常与右上角出现多余手臂的问题**（`avatar.js`、`game.js`、`server/avatar-crouch.test.mjs`）：
  - 在第一人称 / 入座视角下左键查看门票（`ticketInspect`）时，保持 3D 躯干右臂（`limbs[0]`）处于自然下垂状态，仅展示前景特写门票与贴图手掌，消除右上角出现第二只手的问题（右键递票展示 `ticketShow` 仍正常抬手）；
  - 修复先执行 `avatar.pose` 后同步 `avatar.setFirstPerson` 导致的单帧手臂闪烁；
  - 修复入座（`seatEye`）状态下左键查看门票触发视角跳转与 FOV 突变的异常，以及第三人称非首次切入第一人称查看门票时高度与 FOV 未即时对齐导致的镜头下坠/缩放跳变。
- **修复 Linux `SIGTERM` 优雅退出遗漏 `/ws-host-screen` 连接导致 GitHub Actions 卡死的问题**（`server/room.mjs`、`server/screen-share.test.mjs`、`server/huya-danmu.mjs`、`server/bili-advent.mjs`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`）：
  - 在 `room.mjs` 的 `stop()` 中补全终止 `hostScreenWss.clients` 并关闭 `wss`/`hostScreenWss`，避免 `SIGTERM` 后子进程因存活的房主 WebSocket 连接无法退出；
  - 修复 `huya-danmu.mjs` 与 `bili-advent.mjs` 在 `close()` 时先清除 `idle` 定时器后又触发 `drop()` 重建 15 秒未 `unref` 定时器的顺序问题；
  - 为 `screen-share.test.mjs` 添加超时后孤儿进程防护与 `SIGKILL` 兜底，并为 CI/Release 测试 Job 配置 `timeout-minutes: 15`。
- **修复 `zh-official` 频道切台静默忽略与客户端并发竞态**（`room-client.js`、`setup.html`、`inventory.js`、`screen-share.js`、`voice.js`、`settings.js`、`gear-model.js`、`huya-source.js`）：
  - 将 `'zh-official'` 加入 `applyRoomChannel` 白名单，修复全房切至「B站官流 · 原声」后客户端不切台的问题；
  - 修复向导模式下请求 `/screen-share.js` 404 的问题；
  - 复用 `inventory.js` 离屏缩略图 `WebGLRenderer` 并在 `pagehide` 时释放上下文；
  - 修复登录/自动登录、`refreshHostState`、屏幕共享选屏与开始按钮、HTTP 中继轮询、`voice.setMode` 并发与麦克风权限拒绝、房管自定义流编辑覆盖、WebSocket 异常 JSON 解析及自定义队服贴图缓存泄漏等问题。
- **部署脚本、CI 与测试基线统一**（`docker-compose.yml`、`.env.example`、`install.sh`、`server/package.json`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`、`spectator-props.js`、`server/avatar-crouch.test.mjs`）：
  - 修复 Docker Compose 容器端口与 `ROOM_ICE_SERVERS` 引号解析问题（新增 `HOST_PORT` 宿主机映射变量），修复 `install.sh` 管道执行时无法从 `/dev/tty` 交互输入的问题并在 Caddy 分支透传 `X-Real-IP`；
  - 修复 `server/avatar-crouch.test.mjs` 并统一由 `npm test --prefix server` 执行全部 25 组非浏览器测试；`release.yml` 手动触发不再默认覆盖 `:latest` 标签；
  - 移除未使用的 `seat-map.js` 死代码，更新 `README.md`（明确 MIT 协议仅覆盖原创代码并修正文档细节）与 `server/README.md`。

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
