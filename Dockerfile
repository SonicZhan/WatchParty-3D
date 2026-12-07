FROM node:22-alpine

WORKDIR /app

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix server --omit=dev --ignore-scripts

COPY . .

ENV ROOM_HOST=0.0.0.0 \
    ROOM_PORT=41732 \
    ROOM_DATA_DIR=/state

VOLUME ["/state"]
EXPOSE 41732

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:41732/api/health >/dev/null || exit 1

CMD ["node", "server/room.mjs"]
