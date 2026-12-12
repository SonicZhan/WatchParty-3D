FROM node:22-alpine

# Keep media tools isolated from the existing cinema image and its state.
RUN sed -i 's@https://dl-cdn.alpinelinux.org/alpine@https://mirrors.tuna.tsinghua.edu.cn/alpine@g' /etc/apk/repositories \
    && apk add --no-cache ffmpeg python3 py3-pip \
    && python3 -m pip install --no-cache-dir --break-system-packages \
      -i https://pypi.tuna.tsinghua.edu.cn/simple streamlink==8.6.3

WORKDIR /app
COPY commentary-worker.mjs douyu-commentary.mjs commentary-align.mjs ./
USER node
CMD ["node", "commentary-worker.mjs"]
