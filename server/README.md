# 私人影厅房间服务

在项目根目录运行下列命令。服务默认仅监听 `127.0.0.1:41732`（可通过 `ROOM_HOST`、`ROOM_PORT` 配置）。

~~~sh
npm ci --prefix server --omit=dev --ignore-scripts
node server/room.mjs --show-login
node server/room.mjs
~~~

Windows 可运行 `server/start-room.ps1`，使用 `-ShowLogin` 查看本机自动生成的房号和密码。启动不打印明文房间密码。首次创建的房号和密码保存在 `ROOM_DATA_DIR` 的 `room.json`，重启和升级时保留该目录。默认位置为 `server/.local`，仅服务主机账户应有读取权限；Windows 部署要使用该账号的私有目录或配置相应 NTFS 权限。首次设置 `ROOM_PASSWORD` 时仅保存 `scrypt` 哈希，后续使用房主自行保管的原密码。

| 环境变量 | 用途 |
| --- | --- |
| `ROOM_HOST` | 监听地址，默认 `127.0.0.1`（容器或直接局域网监听可用 `0.0.0.0`） |
| `ROOM_PORT` | 监听端口，默认 `41732` |
| `ROOM_DATA_DIR` | 持久配置与状态目录，默认 `server/.local` |
| `ROOM_ID` | 首次初始化使用的 6 至 12 位数字房号 |
| `ROOM_PASSWORD` | 首次初始化使用的入场密码，最少 8 字符 |
| `ROOM_ADMIN_PASSWORD` | 房主管理员密码（至少 6 字符）；未设时读取 `ROOM_DATA_DIR/admin-password` |
| `ROOM_CAPACITY` | 房间人数上限（1 至 50 的整数，默认 12）；设置后覆盖 `room.json` 中持久化的人数上限 |
| `ROOM_SETUP_MODE` | 设为 `1` 且 `room.json` 尚不存在时，先启动 `/setup` 图形化开房向导 |
| `ROOM_SETUP_TOKEN` | 可选，预设首次开房向导提交所需的一次性令牌（未设时自动生成并写入 `ROOM_DATA_DIR/setup-token`） |
| `ROOM_HOST_TOKEN` | 可选，预设 `/setup` 服务端后台首次认证令牌（未设时自动生成并写入 `ROOM_DATA_DIR/host-token`） |
| `ROOM_PUBLIC_URL` | 对外 HTTPS 源，例如 `https://cinema.example:8443`；固定分享地址自动追加 `/r/房号/` |
| `ROOM_ICE_SERVERS` | WebRTC ICE 配置的 JSON 数组，默认空数组（`launcher.mjs` / `docker-compose.yml` 默认注入国内多节点 STUN） |
| `ROOM_TURN_URLS` | 以逗号分隔的 `turn:` 或 `turns:` 中继地址 |
| `ROOM_TURN_SECRET` | 与 coturn 的 `static-auth-secret` 一致的服务器机密；服务按成员签发 12 小时凭据 |
| `ROOM_SESSION_SECONDS` | 登录生存期，默认 `43200` 秒（12 小时）；到期会关闭已建立的 WebSocket、SSE 与宿主会话并释放座位 |
| `ROOM_TRUST_PROXY` | 设为 `1` 后信任反向代理写入的 `X-Real-IP` 与 `X-Forwarded-Proto`。仅当代理剥离来访者自带请求头并由可信网关覆盖写入时才启用 |
| `CLOUDFLARED_TOKEN` | 可选，`launcher.mjs` 使用 Cloudflare Zero Trust 固定隧道时传入的隧道 Token |
| `COMMENTARY_PORT` | 本机独立解说对齐服务端口，默认 `41733` |

浏览器默认记住一次成功的本房登录。持久 Cookie `cinema_remember_<房号>` 包含签名昵称和到期时间，有效期 180 天，仅发往本房所在站点的 `/api/`。HTTPS 站点自动添加 `Secure`，并始终带 `HttpOnly` 和 `SameSite=Strict`。再次加入时可留空密码；用户主动输入的密码始终单独验证。退出会撤销短会话，忘记本房登录会清除设备凭据。房间改密会使旧凭据校验失效。游戏偏好独立保存在当前浏览器。

Linux 可参考 `guansai-room.service`。模板从 `/opt/guansai` 读取静态应用与服务器代码，并用 systemd 的 `StateDirectory` 存储房间。按主机实际 Node 可执行路径调整 `ExecStart`。`/etc/guansai/room.env` 仅给予管理员读取权限。

在已有 HTTPS 入口代理 `/`、`/api/`、`/setup`、`/ws` 与 `/ws-host-screen` 到本机上游。**请保留外部原始 `Host` 头（不要改写为 `127.0.0.1`）**，并在反代层剥离客户端伪造的 `X-Real-IP` / `X-Forwarded-Proto` 后写入真实客户端 IP 与 `https` 协议再开启 `ROOM_TRUST_PROXY=1`。浏览器的麦克风与屏幕共享需要 HTTPS 或 `localhost`。WebRTC 音频经 ICE 协商，可使用 TURN；客户端还可通过同一 HTTPS 入口的 WSS 连接，向指定成员订阅单声道 PCM 兜底音频。

WSS 兜底采用 16 kHz、16 位小端单声道 PCM，每 40 ms 一帧。每个听众与音源独立建立订阅。服务端在 `welcome.pcmFanoutId` 中声明共享目的地址。新版发言端有订阅时只上传一份，服务端将 36 字节的目的地址改为发言者 ID，逐个检查当前订阅、单路速率和接收端积压后转发。房管禁麦对两种发送方式都生效。音频正文仍是 1280 字节，听众无需更换解码器。

连续发言时，每个新版发言端的应用层上行约为 32.9 kB/s。服务器向每位订阅者下发同样的数据量。例如一人发言、49 人订阅时，服务器总下行约 1.61 MB/s，未计协议开销。旧客户端或连接旧服务端时仍逐人上传，持续向 13 人各发送 25 帧/秒会超过旧路径的每秒 300 帧总限额。更新服务后需刷新已打开的页面才能启用新路径。

前端退出登录时发送同源 `POST /api/logout`。此操作撤销该浏览器登录组的会话、释放组内标签占用的座位、关闭该组的弹幕 SSE 连接，并通知其 WebSocket 以 `4001` 关闭。重复请求仍返回 `200`；其他独立登录可继续使用。

### 首次开房向导与 `/setup` 服务端管理后台

- **首次开房向导（`ROOM_SETUP_MODE=1` 且无 `room.json`）**：启动后生成一次性安全令牌并打印完整 `?token=...` 链接（同时写入 `ROOM_DATA_DIR/setup-token`，权限 `0600`），`POST /api/setup/complete` 必须校验该令牌与来源 `Origin`/`Host`，初始化完成后原子落盘配置文件并在同端口热切换为正式影厅服务。
- **永久服务端管理后台（`/setup` & `/api/host/*`）**：影厅运行后访问 `/setup` 始终需要凭管理员密码或服务启动时生成的 `host-token`（`ROOM_DATA_DIR/host-token`）换取 `HttpOnly; SameSite=Strict` 会话 Cookie（**不存在基于 `Host: 127.0.0.1` 的免密旁路**）。锁定（`/api/host/lock`）或轮换管理员密码时，服务端会立即递增认证 epoch 并断开旧的 `/ws-host-screen` 连接。
- 后台支持：内置/自定义直播流预设库（`streams.json`）、虎牙手动备用 FLV（`huya-live-url`）、B 站 `SESSDATA` 验证与加密保存（AES-256-GCM 落盘于 `bili-auth/session.json`）、场次与门票主题编号、人数上限持久化、公网 HTTPS 地址、全房公告、实时成员禁麦/踢出/清场、清空聊天、登录窗隐藏 IP 开关及房主屏幕共享控制。

### 屏幕共享（WebRTC P2P 与可选中继）

- 房主可在 `/setup` 通过 `/ws-host-screen` 发起显示器/窗口/标签页共享；若在后台开启「允许客户端用户发起共享」并配置独立客户端密码（至少 8 位，`scrypt` 哈希存放在 `screen-share.json`），观众可在影厅「设置 → 屏幕共享」验证密码后通过 `/api/screen-share/*` 发起或停止共享。
- 默认采用 **WebRTC P2P 直连**（视频流量不经过 Cloudflare 隧道或节点），`screen-signal` 信令按角色限制（仅共享者可发 `offer`、仅观看者可发 `answer`）；非 Cloudflare 自建环境也可选服务器 HTTP 中继（`watch-relay.mjs`）。

选择 HTTP 中继时，`/api/watch/start` 返回持续上传额度和单包上限。默认持续 640 KiB/s、单包 768 KiB、突发 1.5 MiB。客户端将总录制目标设为用户上限与持续额度 80% 的较小值，最高约 4.19 Mbps。浏览器实际输出会波动。关闭系统声音时只传 VP8，启用声音时传 VP8 和 Opus。服务器出口流量随观看人数增加，部署时还要给语音、重试和其他请求留余量。

上传端依序发送不超过 384 KiB 的分片。限流和临时失败最多尝试 4 次，始终沿用相同序号和字节。连续两次确认时数据已等待至少 1.5 秒且仍有积压，将目标码率降至当前值的 60%，最低 750 kbps。每次共享最多降两档。换档使用新媒体 ID 和新密钥，在同一共享会话内从完整 WebM 头重新缓冲，不重置服务端流量额度。队列上限为 4 MiB、24 片、6.5 秒。持续超限时停止并释放资源。

接收端从最近的关键帧开始，下载超时 6 秒后重新接入。分段被淘汰或媒体 ID 更新也会重新缓冲。中继超过 20 秒没有上传、25 秒没有播放进展，或开启共享后 20 秒仍未开始上传，服务端在请求或定时检查时释放对应共享。WebRTC 直连不经过这条路径。

### 场次和入场票

房主在项目根目录运行 `node server/room.mjs --set-show "冬季总决赛" "017"`，使用与房间服务相同的 `ROOM_DATA_DIR`。在现有容器部署中，可运行 `docker exec guansai-cinema node server/room.mjs --set-show "冬季总决赛" "017"`（工作目录须为项目根目录）。省略最后一个参数会沿用当前场号。命令将新场名和场号原子写入私有数据目录中的 `show.json`，下一位入场者即使用新场次。初始场名是“电竞赛事直播”，场号为“001”。

每次成功进入联机房间，服务端从全场当前尚无在房持票者的座号中等概率抽取一个，签发独立编号的票根。若票座空闲则自动入座；已有观众坐在该处时保留其占座，新持票者在座前站立展示。票面保存入场时的北京时间日期、昵称、支持战队、场名、场号和座位。换座、变更支持战队和管理员改场次均保留原票信息。断开会释放座位，再次成功连接按新的一次入场发票。

入场和后台状态请求通过异步文件元数据检查识别场次更新，共享同一版本的读取与解析。文件不存在时使用默认场次，格式无效时新入场返回 503。等待读取时仍可退出登录或调整容量，服务端在完成 WebSocket 握手前会重新校验会话、来源和剩余名额。

### 官播、自定义流与房内管理

- **内置频道**：`huya`（虎牙 DANK1NG）、`zh`（B 站官流 · 玩机器解说，自动静音 B 站原声并接入玩机器解说）、`zh-official`（B 站官流 · 21622811 原声）、`bili1883358196`（B 站 CS-advent）、`en`（PGL 英语），以及 `custom`（自定义 `bili` / `huya` / `hls` / `flv` / `iframe`）。首次启动默认频道为 `zh`。
- **房间内管理（`/api/admin/*`）**：管理员入房后可在「设置 → 房间管理」输入管理员密码解锁（验证通过后签发 180 天 `HttpOnly; SameSite=Strict` Cookie `cinema_admin_<roomId>`，绑定当前账号 `voiceKey` 与管理员密码，支持手动「取消本机免密」），可在线切台、管理成员（禁麦/踢出）、发布公告、修改人数上限（1–50 人，持久化到 `room.json`）及轮换房间密码。
- **服务端 B 站 / 虎牙高清解析**：`/api/bili-stream` 与 `/api/bili-advent` 使用服务端加密保存的 `SESSDATA` 拉取高清流（含短时缓存与并发合并，Cookie 永不发往客户端）；`/api/huya-stream` 为当前激活的自定义虎牙房提供匿名签名路线（无需登录态）。
- **实时弹幕与对齐**：虎牙与 B 站弹幕 SSE（`/api/huya-danmu`、`/api/bili-advent-danmu`）均在建立连接时校验登录态，并在成员被踢、登出或会话过期时立即关闭；解说音频通过 `/api/commentary/*` 转发到本机 `127.0.0.1:COMMENTARY_PORT`；PGL 英语官播通过 `/api/programme/clock` 对齐观看进度。

虎牙和 B 站各自复用一条弹幕上游连接与一个心跳计时器。单平台 SSE 上限取 48 和当前房间容量两倍中的较大值，缩容时为仍在场的成员预留重连名额。50 人房间每个平台允许 100 条流，超额返回 503 并提示 5 秒后重试。最后一名观众离开 15 秒后释放上游。

### 独立解说服务

从仓库根目录运行 `docker compose --profile commentary up -d --build` 可构建并启动可选解说服务。镜像仅复制三个运行模块，不需要挂载主服务数据目录。它与主服务共享网络，监听回环地址上的 `COMMENTARY_PORT`，默认 41733。直接运行源码时，另开终端执行 `node server/commentary-worker.mjs`，确保 FFmpeg、FFprobe 和 Streamlink 可用。对应可执行文件可用 `FFMPEG_PATH`、`FFPROBE_PATH`、`STREAMLINK_PATH` 指定。

首次查询解说状态会启动开播检查。无观众请求约 60 秒后停止拉流并清理临时文件。FFmpeg 每秒采集 4 帧、每帧 16 × 9 灰度值，同时输出约 2 秒一段的 AAC 音频。保留 92 段，分段索引异步读取后复用 250 毫秒。浏览器约每 500 毫秒采样一次，有至少 6 秒有效画面才申请对齐。每个工作进程最多积累 50 次匹配额度，每秒补充 8 次。收到 429 后客户端会错开重试。切换源、拖动进度或时间线不连续时需重新校验。官播原声只在明确检测到解说离线时恢复。

### 内部说明：传统 HTTP 中继（`watch-relay.mjs`）

`watch-relay.mjs` 与 `watch-sync.js` 为早期 VP8/Opus WebM 切片 HTTP 中继实现。当前主页面已不再默认加载 `watch-sync.js`；配置房间管理员后，普通观众无法直接开启传统标签页共享，仅当房主在「屏幕共享」中显式选择 `relay` 传输模式时由受控权限通道复用该中继管道。`watch-sync.js` 暂保留以支持 `server/watch-quality.test.mjs` 的画质基准测试。

### 命令行与 Agent 操作（`server/cli.mjs`）

除浏览器 `/setup` 后台外，服务端提供零依赖命令行工具 `server/cli.mjs`，并在 `/api/host/*` 接口支持 `Authorization: Bearer <host-token>` 鉴权，方便纯终端管理员、自动化脚本与 AI Agent 直接操控（无需浏览器 Cookie 或 `Origin` 头）。

- **鉴权与令牌**：
  - `host-token` 默认在每次服务启动时重新生成并写入 `ROOM_DATA_DIR/host-token`（权限 `0600`）；若设置了 `ROOM_HOST_TOKEN`，重启后保持固定。
  - Bearer 鉴权失败与网页解锁共用每 IP 每分钟 6 次（全局 60 次）的限流保护；连续失败将返回 `429`（CLI 退出码 `6`）。
- **地址与环境变量**：
  - `--url <base>` / `GUANSAI_URL`：服务端基址，默认 `http://127.0.0.1:${ROOM_PORT||41732}`。
  - `--token <t>` / `GUANSAI_HOST_TOKEN` / `ROOM_HOST_TOKEN` / `--token-file <path>`：后台令牌，默认读取 `<ROOM_DATA_DIR>/host-token`（未设 `ROOM_DATA_DIR` 时为 `server/.local/host-token`）。
  - `--data-dir <dir>`：覆盖 `ROOM_DATA_DIR`（离线命令与默认令牌路径均使用该目录）。
- **脚本与 Agent 友好参数**：
  - `--json`：`stdout` 仅输出单个 JSON 文档；错误以 `{"ok":false,"error","message","status"}` 输出到 `stderr`。
  - `-y, --yes`：确认高风险操作（`kick`、`kick-all`、`room-password`、`admin-password`、`chat clear`、`lock`、`bili-auth clear`）；非 TTY 或 `--json` 模式未传 `--yes` 时直接以退出码 `5` 拒绝执行。
  - **退出码**：`0` 成功、`1` 服务端/常规错误、`2` 用法错误、`3` 鉴权失败（401/403）、`4` 连接失败、`5` 缺少 `--yes` 确认、`6` 请求被限流（429）。

| 命令 | 说明 |
| --- | --- |
| `commands [--json]` / `help [cmd]` | 输出机器可读命令目录（供 Agent 发现）或帮助文本 |
| `health` / `status` / `members` | 健康检查（免鉴权）、查看房间全量状态、列出在线成员 |
| `kick` / `mute` / `unmute <member>` | 按成员 ID 或唯一精确昵称踢人/禁麦/解除；另有 `mute-all` / `unmute-all` / `kick-all` |
| `channel [set \| custom \| preset]` | 查看当前频道，或切换内置频道、自定义流、已保存预设 |
| `streams [list \| add \| remove]` | 查看、保存或删除自定义直播源预设（支持 `--activate` 立即切台） |
| `show set <名称> [编号]` / `capacity <1-50>` | 更新门票场次与持久化房间人数上限 |
| `announce <文本> \| --clear` / `public-url` | 发布或清空全房公告；设置或清除公网 `https://` 分享地址 |
| `room-password` / `admin-password` | 修改房间入场密码或管理员密码（支持 `--stdin` 从标准输入读取） |
| `chat clear` / `huya-manual` / `bili-auth` | 清空聊天记录、配置虎牙手动备用 FLV、管理 B 站 `SESSDATA`（支持 `--stdin`） |
| `hide-ip on\|off` / `screen-share stop` / `lock` | 开关登录窗隐藏 IP、停止屏幕共享、吊销后台 Cookie 与宿主共享 WS |
| `api <METHOD> </api/...> [--data '<json>']` | 原样调用 `/api/*` 的通用兜底入口 |
| `init` / `login` / `token [--link]` | 离线无界面初始化 `room.json`、查看入场信息或生成 `/setup?token=...` 链接 |

~~~sh
# 无界面离线初始化（无需先启动服务或打开网页向导）
printf '%s\n' '<ROOM_PASSWORD>' | node server/cli.mjs init --room-id 12345678 --password-stdin --admin-password '<ADMIN_PASSWORD>' --capacity 16

# 本机状态查询与切台（--json 适合脚本与 Agent）
node server/cli.mjs status --json
node server/cli.mjs channel set zh-official --json

# Docker 容器内执行（自动读取容器环境变量 ROOM_DATA_DIR=/state）
docker exec guansai-cinema node server/cli.mjs status --json

# 直接使用 curl + Bearer 令牌调用后台接口（无需 Cookie 与 Origin 头）
curl -sS -H "Authorization: Bearer $(cat state/host-token)" http://127.0.0.1:41732/api/host/state
curl -sS -X POST -H "Authorization: Bearer $(cat state/host-token)" -H "Content-Type: application/json" -d '{"capacity":20}' http://127.0.0.1:41732/api/host/capacity
~~~

> **安全提示**：`host-token` 等同于完整的服务端后台控制权限。远程调用务必通过 `https://<YOUR_SERVER_IP>:80` 或 SSH / `docker exec` 在本机回环执行；切勿将令牌或密码写入 Git 仓库、脚本日志，修改密码与 SESSDATA 时优先使用 `--stdin` / `--password-stdin` 避免留在 shell 历史记录中。

### 房间同步和静态资源

新版服务在 `welcome.stateBatch` 提供版本和字段顺序。客户端用 `{"type":"state-batch","version":1}` 启用后，服务端在当前一轮网络事件处理结束时发送 `states` 文本帧，`rows` 的每行依次包含成员 ID 和约定字段。发送者不会收到自己的行。座位、聊天、信令及成员变化之前会先发出待处理的姿态。旧客户端保持逐条 `state`，新客户端连接旧服务也使用原格式。无额外量化。发送积压超过 512 KiB 时断开慢连接，其他观众照常接收。

客户端通常每隔约 65 毫秒发送一次姿态。举牌、收牌、切换道具和查看门票时可提前到 40 毫秒。后台标签页有额外的保活发送。PCM 仍独立即时转发。

普通房间广播按事件复用一次编码结果。批量姿态按行编码一次，参与发送的成员各自接收去掉自己这一行的版本。两者都使用 WebSocket 文本帧。服务端按接收者检查积压，定向语音信令和二进制 PCM 仍走各自的发送路径。角色状态最多每 35 ms 接收一次。无声时已发送的相同姿态会跳过，非零语音电平即使不变也会更新口型计时。转身、头部、急停和视线五个动画字段与上次发出的值相差小于 `1e-9` 时可忽略，位置、身体朝向、座位和道具不使用这个阈值。新成员在 `welcome` 中取得当前快照。

`room.mjs` 先检查静态资源白名单，再交给 `static-assets.mjs`。白名单内的资源仍使用 `Cache-Control: no-cache`，浏览器带上匹配的 `If-None-Match` 时，服务端返回无正文的 `304`。Brotli、gzip 和原文件各有独立的弱 ETag，服务端每次都检查文件元数据。同一文件版本和编码的并发请求共用一次压缩，最多保留 128 个条目。更新文件时建议用原子替换。房间 API、后台 `/setup` 和媒体中继不使用这个缓存。

### 测试

在根目录依次运行 [package.json](package.json) 的后端、入口和浏览器测试。集成测试使用临时目录与随机本地端口，覆盖登录、座位、信令、管理权限、持久化、静态资源缓存与多人同步。

~~~sh
npm test --prefix server
npm run test:ingress --prefix server
npm run test:browser --prefix server
~~~

- `test` 包括声音策略、解说匹配、独立解说进程、HTTP 中继和房间协议。请安装 FFmpeg 与 FFprobe 并检查实际的跳过数。解说进程测试仅使用镜像声明的运行文件，替换外部节目源，实际执行分段、灰度帧提取及音轨探测。
- `test:ingress` 需要 Python 3.11 以上和 OpenSSL，Windows 上可设置 `PYTHON_BIN` 与 `OPENSSL_BIN`。测试创建本地临时证书和 50 个独立登录，经过 TLS 入口建立 50 条 WebSocket、50 条弹幕流、50 条重连和 50 个并发页面请求。
- 设置 `CINEMA_INGRESS_SOAK_SECONDS=180` 再运行 `test:ingress` 可延长为 3 分钟持续负载。重连稳定后保留 50 条弹幕流，同时发送 50 人姿态、聊天和一路合成 PCM，检查心跳、接收顺序和分发数量。默认只运行连接容量检查，持续负载最多可设为 3600 秒。
- `test:browser` 串行运行浏览器、画质与模拟麦克风测试。需要 Edge 或 Chromium、WebGL、FFmpeg 以及 Playwright。可用 `CHROME_BIN` 指定浏览器，用 `CODEX_MCP_NODE_PATH` 指向包含 Playwright 的 `node_modules` 目录。测试使用合成媒体，结果不代表外部直播平台状态。
- CI 运行前两组，并检查可选解说镜像的构建及离线启动。发布流程复用 `test`。浏览器组单独运行。

### 本机多人负载基准

先安装服务端依赖，再从项目根目录运行。每次使用全新的临时房间和回环端口，不需要现有房间配置或直播平台账号。

~~~sh
node tools/benchmark-room.mjs 12
node tools/benchmark-room.mjs 50
node tools/benchmark-room.mjs 50 --legacy
node tools/benchmark-room.mjs 50 --staggered
node tools/benchmark-room.mjs 50 --staggered --legacy
~~~

参数为 2–50 个连接，默认 12。脚本先用 12 个并发请求读取同一个 Brotli 脚本，再用返回的 ETag 复访。WebSocket 预热后按全员活动、四分之一活动（向上取整）、全员静止的顺序各发送 24 轮，轮间等待 70 ms。每轮变化和转为静止的最后一帧都按收发双方校验。

`--legacy` 关闭批量协商，用于同一服务器上的旧协议对照。`--staggered` 在一轮内分组错开发送，实际间隔受操作系统定时器影响。输出为单行 JSON。

| 字段 | 含义 |
| --- | --- |
| `messages`、`packets` | 所有接收者收到的姿态行总数与实际 WebSocket 文本消息数 |
| `bytes`、`elapsedMs` | HTTP 正文或下行状态文本的字节数和包含发送间隔的耗时。平均 Mbps 可用 `bytes × 8 / elapsedMs / 1000` 计算 |
| `p50Ms`、`p95Ms`、`p99Ms` | 本机发送到接收回调的延迟分位数 |
| `serverCpuMs`、`rssMiB` | 房间子进程的 CPU 时间与测量结束时的常驻内存 |
| `loopP95Ms`、`loopMaxMs` | Node 事件循环延迟，名义采样间隔 5 毫秒，结果包含系统定时器粒度 |
| `sampledPeakBufferedBytes` | 同一采样间隔观察的最大 WebSocket 待发送字节数，短于间隔的峰值可能漏采 |

建议在空闲机器上交替运行多次，比较中位数与范围。回环负载不含公网 TLS、直播和浏览器渲染。另可设置 `CINEMA_POSE_PROBE=batch` 或 `legacy`、`CINEMA_POSE_VIEWERS=50` 后执行 `node --test server/spectator-game-browser.test.mjs`。它使用两个浏览器页面和额外模拟成员，记录 24 次举牌、收牌从鼠标事件到对方 WebGL 提交渲染的耗时，未包含显示器实际出光时间。

## 部署示例

使用仓库的 Python 入口时，`INGRESS_MAX_CONNECTIONS` 默认 400，按 50 个座位、每人 8 条 TCP 连接预留。可在入口服务的环境里设置正整数覆盖。systemd 单元设置 `LimitNOFILE=4096`。调整时同时检查文件描述符、TLS 内存和实际站点并发。该选项独立于 Node 的入场人数限制。

固定入口形如 `https://<YOUR_SERVER_IP>:80/r/<ROOM_ID>/`。影厅使用独立容器 `guansai-cinema`，复用 `node:22-alpine` 镜像，后端监听 `127.0.0.1:41732`。运行代码只读挂载到 `/app`，房间凭据位于同级受限 `state` 目录，更新时保留 `state` 和 `app.env`。

公网入口由 `guansai-ingress.service` 提供，同一 TCP 端口接收加密的游戏连接及证书签发所需的 HTTP-01 请求，证书续期由 `guansai-ingress-renew.timer` 管理。若采用 Caddy/Nginx HTTPS 反代，请确保反代层覆盖写入真实 `X-Real-IP` 与 `X-Forwarded-Proto` 后再开启 `ROOM_TRUST_PROXY=1`。语音直连使用 STUN，直连失败时客户端可通过已认证的房间 WebSocket 订阅单声道 PCM 兜底音频。
