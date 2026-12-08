#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="${WATCHPARTY_DIR:-/opt/watchparty-3d}"
PORT="${WATCHPARTY_PORT:-41732}"
IMAGE_TAG="${WATCHPARTY_TAG:-latest}"
DOMAIN="${WATCHPARTY_DOMAIN:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --tag) IMAGE_TAG="$2"; shift 2 ;;
    *) shift ;;
  esac
done

echo "=================================================="
echo "  WatchParty-3D 一键部署脚本 (Docker + /setup 向导)"
echo "=================================================="

if ! command -v docker >/dev/null 2>&1; then
  echo "[1/4] 正在安装 Docker..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker || true
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "错误：未检测到 docker compose 插件，请先安装 Docker Compose v2。"
  exit 1
fi

if [[ -z "$DOMAIN" && -r /dev/tty && -w /dev/tty ]]; then
  read -r -p "安装目录 [默认 ${INSTALL_DIR}]: " INPUT_DIR < /dev/tty || true
  [[ -n "${INPUT_DIR:-}" ]] && INSTALL_DIR="$INPUT_DIR"

  read -r -p "公网域名（留空仅本机/HTTP访问；填入已解析域名可自动开启免费 Caddy HTTPS 以支持外网开麦）: " INPUT_DOMAIN < /dev/tty || true
  [[ -n "${INPUT_DOMAIN:-}" ]] && DOMAIN="$INPUT_DOMAIN"
fi

echo "[2/4] 创建部署目录: ${INSTALL_DIR}"
mkdir -p "${INSTALL_DIR}/data"
cd "${INSTALL_DIR}"

IMAGE="ghcr.io/soniczhan/watchparty-3d:${IMAGE_TAG}"

if [[ -n "$DOMAIN" ]]; then
  cat > Caddyfile <<EOF
${DOMAIN} {
  reverse_proxy watchparty:41732 {
    header_up X-Real-IP {remote_host}
  }
}
EOF
  cat > docker-compose.yml <<EOF
services:
  watchparty:
    image: ${IMAGE}
    container_name: watchparty-3d
    restart: unless-stopped
    environment:
      ROOM_SETUP_MODE: "1"
      ROOM_HOST: "0.0.0.0"
      ROOM_PORT: "41732"
      ROOM_DATA_DIR: /state
      ROOM_PUBLIC_URL: "https://${DOMAIN}"
      ROOM_TRUST_PROXY: "1"
      ROOM_ICE_SERVERS: '[{"urls":["stun:stun.miwifi.com:3478","stun:stun.qq.com:3478","stun:stun.chat.bilibili.com:3478","stun:stun.cloudflare.com:3478","stun:stun.l.google.com:19302"]}]'
    expose:
      - "41732"
    volumes:
      - ./data:/state

  caddy:
    image: caddy:2-alpine
    container_name: watchparty-caddy
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config

volumes:
  caddy_data:
  caddy_config:
EOF
  SETUP_URL="https://${DOMAIN}/setup"
else
  cat > docker-compose.yml <<EOF
services:
  watchparty:
    image: ${IMAGE}
    container_name: watchparty-3d
    restart: unless-stopped
    environment:
      ROOM_SETUP_MODE: "1"
      ROOM_HOST: "0.0.0.0"
      ROOM_PORT: "41732"
      ROOM_DATA_DIR: /state
      ROOM_ICE_SERVERS: '[{"urls":["stun:stun.miwifi.com:3478","stun:stun.qq.com:3478","stun:stun.chat.bilibili.com:3478","stun:stun.cloudflare.com:3478","stun:stun.l.google.com:19302"]}]'
    ports:
      - "${PORT}:41732"
    volumes:
      - ./data:/state
EOF
  SETUP_URL="http://127.0.0.1:${PORT}/setup"
fi

echo "[3/4] 拉取镜像 ${IMAGE}..."
docker compose pull

echo "[4/4] 启动 WatchParty-3D..."
docker compose up -d

echo ""
echo "=================================================="
echo "  部署完成！请查看容器日志获取带一次性令牌的首次开房向导链接："
echo "  ${SETUP_URL}"
echo ""
echo "  常用运维命令（在 ${INSTALL_DIR} 执行）："
echo "    docker compose logs watchparty | grep token   # 获取向导/后台令牌链接"
echo "    docker compose logs -f    # 查看日志"
echo "    docker compose pull && docker compose up -d  # 升级版本"
echo "=================================================="
