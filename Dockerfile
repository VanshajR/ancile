FROM node:26-slim AS base
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/ai/package.json packages/ai/
COPY apps/bot/package.json apps/bot/
COPY apps/inspector/package.json apps/inspector/

# Opens links and files from strangers. Gets no bot token, no database and no AI key.
FROM base AS inspector
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tesseract-ocr && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev --workspace @ancile/inspector
# The picture classifier is big, so it isn't a normal dependency. The link puts it where Node looks after /app.
RUN mkdir /opt/nsfw && npm install --prefix /opt/nsfw --ignore-scripts --no-audit --no-fund nsfwjs@4.3.0 @tensorflow/tfjs@4.22.0 && ln -s /opt/nsfw/node_modules /node_modules
# Optional: a small browser that shows where scripts lead (docker compose build --build-arg OBSCURA=on).
ARG OBSCURA=off
RUN if [ "$OBSCURA" = on ]; then set -e; \
  case "$(uname -m)" in \
    x86_64) sum=49e252e1d030f367fd1c8cbf62a456b70cbacf4be5e848cb96f39eaec3b5aad5 ;; \
    aarch64) sum=2e3257b1d6c73c5dd39d37bc5565442cb806140427b35042d479da9d8b1235d0 ;; \
    *) echo "Obscura has no build for this processor"; exit 1 ;; \
  esac; \
  node -e 'fetch(process.argv[1]).then(async(r)=>{if(!r.ok)throw r.status;require("fs").writeFileSync("/tmp/o.tgz",Buffer.from(await r.arrayBuffer()))})' "https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.9/obscura-$(uname -m)-linux-no-render.tar.gz"; \
  echo "$sum  /tmp/o.tgz" | sha256sum -c -; mkdir /opt/obscura; tar -xzf /tmp/o.tgz -C /opt/obscura; rm /tmp/o.tgz; fi
COPY packages/core packages/core
COPY apps/inspector apps/inspector
ENV INSPECTOR_HOST=0.0.0.0
USER node
CMD ["node", "apps/inspector/src/index.ts"]

FROM base AS bot
RUN npm ci --omit=dev --workspace @ancile/bot
COPY packages packages
COPY apps/bot apps/bot
ENV DATABASE_PATH=/data/ancile.db
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
CMD ["node", "apps/bot/src/index.ts"]
