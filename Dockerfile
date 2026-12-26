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
